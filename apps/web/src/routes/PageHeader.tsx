import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { MoreIcon } from './icons.js';

/** Below this width (px) a step before the title is folded into "…" rather than cut shorter. */
const MIN_STEP = 64;

/**
 * Where the page's header goes: the left of the app's top row, with the account menu on the
 * right (AppLayout). Null outside the signed-in layout (tests, public pages).
 */
export const HeaderSlotContext = createContext<HTMLElement | null>(null);

/** Whether the top row is the phone's one bar (AppLayout, under 640 px, with navigation). */
export const HeaderBarContext = createContext(false);

/**
 * PageHeader: the page's title (its one `h1`) on the app's top row, beside the account menu,
 * instead of a row of its own under it. Two shapes:
 *
 * - A page with no breadcrumb (Home, Users, an administration page): the title, and `actions`
 *   beside it (the page's main button).
 *
 *     <PageHeader title={t('team.title')} actions={<Button onClick={invite}>…</Button>} />
 *
 * - A page inside something (a project's tab): the breadcrumb is the title. `parents` are the
 *   links before it, `title` is the `h1` (shown bold, as the breadcrumb's main step) and
 *   `current` the step after it (the open tab), marked `aria-current="page"`.
 *
 *     <PageHeader
 *       parents={[<Link to="/projects">{t('designer.projects')}</Link>]}
 *       title={<Link to="/projects/$projectId" params={{ projectId }}>{name}</Link>}
 *       icon={<ProjectLogo project={p} className="h-7 w-auto" />}
 *       current={tabLabel(tab)}
 *     />
 *
 * The header is moved (a React portal) into the top row; screen readers and tests still find
 * the `h1` and the `nav` named "Breadcrumb" in `main`. Outside the app's layout it renders in
 * place. A page renders one PageHeader.
 *
 * On a phone (under 640 px) the top row is one bar of about 56 px (☰, the title, up to two
 * icons, the avatar): the breadcrumb is "‹ parent" (a link back to the last of `parents`) and
 * the title; `current` is left out (the tabs say it). `actions` go behind a «⋯» in the bar,
 * unless the page gives `phoneActions` (at most two icons, or a short button), shown instead.
 * From 640 px to 1024 px the actions stay on the breadcrumb's line (they do not wrap to a row of
 * their own); from 1024 px nothing changes.
 *
 *     <PageHeader
 *       title={name}
 *       actions={<><UndoButton /><RedoButton /><Button>Publish…</Button></>}
 *       phoneActions={<><UndoButton /><RedoButton /><Button>Publish…</Button></>}
 *     />
 */
export function PageHeader({
  title,
  parents,
  current,
  icon,
  aside,
  actions,
  phoneActions,
  phoneBack = true,
  noPrint = false,
}: {
  /** The `h1`'s content. */
  title: ReactNode;
  /** Breadcrumb steps before the title (links). With none, there is no breadcrumb. */
  parents?: ReactNode[];
  /** The breadcrumb step after the title: where in it the page is. */
  current?: ReactNode;
  /** Shown just before the title (a logo). */
  icon?: ReactNode;
  /** Small things right after the title (a status link). */
  aside?: ReactNode;
  /** The page's main buttons, after the title. On a phone, behind a «⋯» (see `phoneActions`). */
  actions?: ReactNode;
  /**
   * What the phone's bar shows instead of `actions` (under 640 px): at most two icon buttons
   * (named), or one short button. `null` shows nothing there; left out, `actions` go behind «⋯».
   */
  phoneActions?: ReactNode;
  /**
   * `false`: no "‹" before the title in the phone's bar (its ☰ already leads to the parent),
   * leaving the room to a title that is cut short otherwise (the questionnaire designer).
   */
  phoneBack?: boolean;
  /** Left out of the printout (a page that is printed, like the paper forms). */
  noPrint?: boolean;
  /**
   * Kept for callers that ask for one line: the breadcrumb is always on one line now (its
   * steps shrink with an ellipsis instead of wrapping).
   */
  nowrap?: boolean;
}) {
  const { t } = useTranslation();
  const slot = useContext(HeaderSlotContext);
  // The phone's bar (AppLayout's top row on a phone); outside it (no layout, or a person
  // waiting for a role) the actions stay as they are.
  const phone = useContext(HeaderBarContext) && !!slot;
  const count = parents?.length ?? 0;
  // A state, not a ref: the header first renders in place, then again in the top row's slot.
  const [nav, setNav] = useState<HTMLElement | null>(null);
  // How many of the first steps are folded into "…" because the breadcrumb has no room.
  const [fold, setFold] = useState(0);
  // Bumped when the room or the fonts change: the breadcrumb is measured again.
  const [room, setRoom] = useState(0);
  // What the last measure was for (room and words), and with how many steps folded.
  const basis = useRef('');
  const measured = useRef(-1);
  useLayoutEffect(() => {
    const box = nav?.parentElement;
    if (!box) return;
    let width = box.clientWidth;
    const again = () => setRoom((n) => n + 1);
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (box.clientWidth === width) return;
            width = box.clientWidth;
            again();
          });
    ro?.observe(box);
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    fonts?.addEventListener('loadingdone', again);
    return () => {
      ro?.disconnect();
      fonts?.removeEventListener('loadingdone', again);
    };
  }, [nav]);
  // After a render: fold one more step while a step before the title is squeezed to a few
  // letters, or the title (or what is beside it) is cut short. The folded steps' names go in
  // the "…"'s title; a step cut short gets its whole name in its title. New room or new words
  // (another language, a name loaded) start again from the whole breadcrumb. It stops by
  // itself: `fold` only grows up to `count`, and nothing is measured twice for the same state.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- measures after renders that change it
  useLayoutEffect(() => {
    if (!nav) return;
    const steps = [...nav.querySelectorAll<HTMLElement>('[data-crumb]')];
    const main = nav.querySelector('[data-crumb-main]');
    const text = (li: HTMLElement) => li.firstElementChild?.textContent?.trim() ?? '';
    const now = `${room}|${nav.parentElement?.clientWidth ?? 0}|${steps.map(text).join('/')}|${main?.textContent ?? ''}`;
    if (now !== basis.current) {
      basis.current = now;
      measured.current = -1;
      if (fold) {
        setFold(0);
        return;
      }
    }
    if (measured.current === fold) return;
    measured.current = fold;
    const cut = (el: Element | null) =>
      !!el && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1;
    steps.forEach((li, i) => {
      if (i === fold - 1) li.title = steps.slice(0, fold).map(text).join(' / ');
      else if (i >= fold && cut(li.firstElementChild)) li.title = text(li);
      else li.removeAttribute('title');
    });
    const squeezed = steps.slice(fold).some((li) => {
      const el = li.firstElementChild;
      return !!el && el.clientWidth > 0 && el.clientWidth < Math.min(el.scrollWidth, MIN_STEP);
    });
    const mainCut = [...(main?.querySelectorAll('.truncate') ?? [])].some(cut);
    if ((squeezed || mainCut) && fold < count) setFold(fold + 1);
  });
  const heading = (
    <h1
      className={
        parents?.length
          ? // The breadcrumb's last step gives way only when nothing else can: the steps before
            // it fold first, then what is beside it (a name, shrinking 100 times faster) is cut.
            'inline-flex min-w-0 items-center gap-2 text-lg font-bold text-navy'
          : // On a phone's bar, one line cut short with "…".
            'text-xl font-bold max-sm:min-w-0 max-sm:truncate max-sm:text-lg min-[900px]:text-2xl'
      }
    >
      {/* A title that is a link (the project's name, back to its start) is a 44 px target on a
          touch screen, as the steps before it: a block, cut short with "…" itself, its 28 px
          line and 8 px above and below (more would make the phone's bar taller than 56 px). */}
      {parents?.length ? (
        <span className="min-w-0 truncate pointer-coarse:[&>a]:block pointer-coarse:[&>a]:min-h-11 pointer-coarse:[&>a]:truncate pointer-coarse:[&>a]:py-2">
          {title}
        </span>
      ) : (
        title
      )}
    </h1>
  );
  const back = parents?.length ? backLink(parents[parents.length - 1], t) : null;
  const body = parents?.length ? (
    <nav
      ref={setNav}
      aria-label={t('ui.breadcrumb')}
      className="min-w-0 text-sm text-slate-600"
      data-header-body=""
    >
      {/* One line. Without room, the steps before the title give way first: they are cut short
          ("Household Su…"), then folded from the first one into one "…" (the link of the last
          folded step, their names in its title). On a phone only the title and the step after
          it (the top bar has the way back). */}
      <ol className="flex min-w-0 items-center gap-x-1.5">
        {/* On a phone: "‹", the way back to the last step before the title. */}
        {back && phoneBack ? <li className="flex flex-none sm:hidden">{back}</li> : null}
        {parents.map((p, i) => (
          <li
            key={i}
            data-crumb={i === fold - 1 ? 'folded' : ''}
            className={`items-center gap-1.5 whitespace-nowrap pointer-coarse:[&>a]:py-3 ${
              back || i < count - 1 ? 'max-sm:hidden' : ''
            } ${
              i < fold - 1
                ? 'hidden'
                : i === fold - 1
                  ? "flex flex-none [&>:first-child]:text-[0px] [&>:first-child]:after:text-sm [&>:first-child]:after:content-['…']"
                  : 'flex min-w-0 max-w-[14rem] shrink-[1000] [&>:first-child]:truncate'
            }`}
          >
            {p}
            <span aria-hidden="true">/</span>
          </li>
        ))}
        <li className="flex min-w-0 items-center gap-2 [&>h1~*]:shrink-[100]" data-crumb-main="">
          {icon}
          {heading}
          {aside}
        </li>
        {current ? (
          <li className="flex min-w-0 flex-none items-center gap-1.5 whitespace-nowrap max-sm:hidden">
            <span aria-hidden="true">/</span>
            <span aria-current="page" className="font-medium text-slate-700">
              {current}
            </span>
          </li>
        ) : null}
      </ol>
    </nav>
  ) : (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 max-sm:flex-nowrap"
      data-header-body=""
    >
      {icon}
      {heading}
      {aside}
    </div>
  );
  // On a phone: the page's own icons, or its actions behind «⋯»; elsewhere the actions.
  const shown = phone ? (
    phoneActions !== undefined ? (
      phoneActions
    ) : actions ? (
      <HeaderMore label={t('ui.pageActions')}>{actions}</HeaderMore>
    ) : null
  ) : (
    actions
  );
  const header = (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 max-lg:flex-nowrap max-sm:gap-x-1 ${noPrint ? 'no-print' : ''}`}
      data-page-header=""
    >
      {body}
      {shown ? (
        <div
          className="flex flex-wrap items-center gap-2 max-lg:ml-auto max-lg:flex-none max-lg:flex-nowrap max-sm:gap-1"
          data-header-actions=""
        >
          {shown}
        </div>
      ) : null}
    </div>
  );
  return slot ? createPortal(header, slot) : header;
}

/** The words of a breadcrumb step (a link with text), for the phone's "‹"'s name. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

/**
 * The phone's way back: the last step before the title (a link), drawn as "‹" and named
 * "Back to <step>". Nothing when the step is not a link-like element.
 */
function backLink(step: ReactNode, t: TFunction) {
  if (!isValidElement<{ children?: ReactNode; className?: string }>(step)) return null;
  // A plain element other than a link (an unclickable step) is no way back.
  if (typeof step.type === 'string' && step.type !== 'a') return null;
  const place = textOf(step.props.children).trim();
  if (!place) return null;
  return cloneElement(
    step as ReactElement<Record<string, unknown>>,
    {
      key: 'back',
      'aria-label': t('ui.backTo', { place }),
      title: t('ui.backTo', { place }),
      className:
        '-mx-1.5 grid h-11 w-11 flex-none place-items-center rounded-full text-2xl leading-none hover:bg-current/10',
      'data-crumb-back': '',
    },
    <span aria-hidden="true">‹</span>,
  );
}

/**
 * «⋯» in the phone's bar: the page's actions in a small panel under it (a page may also use it
 * in its `phoneActions`, for what does not fit). Escape, a click
 * elsewhere or a click on an action closes it; Escape puts the focus back on «⋯». An action
 * marked `data-keep-open` (undo, redo: often pressed twice) leaves it open.
 */
export function HeaderMore({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // Actions that all render nothing (a fragment of nulls): no «⋯» at all.
  const [empty, setEmpty] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- after each render: what it holds may change
  useLayoutEffect(() => setEmpty(!panel.current?.childElementCount));
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    box.current
      ?.querySelector<HTMLElement>(`[id="${id}"] :is(button:not(:disabled), a, select, input)`)
      ?.focus();
    return () => document.removeEventListener('mousedown', away);
  }, [open, id]);
  if (!Children.count(children)) return null;
  return (
    <div
      ref={box}
      className={empty ? 'hidden' : 'relative'}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        title={label}
        onClick={() => setOpen(!open)}
        className="grid h-11 w-11 place-items-center rounded-full hover:bg-current/10 aria-expanded:bg-current/10"
      >
        <MoreIcon className="h-5 w-5" />
      </button>
      <div
        ref={panel}
        id={id}
        hidden={!open}
        data-popover=""
        // A click on one of the actions does it and closes the panel (after the action runs).
        onClick={(e) => {
          const hit = (e.target as HTMLElement).closest('button, a');
          if (hit && !hit.hasAttribute('data-keep-open')) setOpen(false);
        }}
        className="absolute right-0 top-12 z-40 flex w-max max-w-[calc(100vw-2rem)] flex-col items-stretch gap-2 rounded-xl border border-slate-200 bg-white p-3 text-slate-800 shadow-card"
      >
        {children}
      </div>
    </div>
  );
}
