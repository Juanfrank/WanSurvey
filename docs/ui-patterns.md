# Screen patterns: less scrolling, less crowding

Lists open with their rows, not with blocks of controls above them. Filters wait behind a
button, row actions behind "⋯", the actions on ticked rows appear only when something is ticked,
and forms that create something open in a side panel. The building blocks are in
`apps/web/src/routes/` and exported from `routes/ui.tsx`; each file starts with a comment on how
to use it. The **case list** (`apps/web/src/cases/CasesTab.tsx`) is the reference screen that uses
them all. Translation keys in the examples below that the case list does not use are illustrative.

| Need                                                    | Use               | File                    |
| ------------------------------------------------------- | ----------------- | ----------------------- |
| The page title, beside the account menu                 | `PageHeader`      | `routes/PageHeader.tsx` |
| First-level tabs on one line, the seldom used in "More" | `OverflowTabList` | `routes/tabs.tsx`       |
| Search, filters, the filters that are on, list tools    | `FilterBar`       | `routes/FilterBar.tsx`  |
| Actions on the ticked rows                              | `BulkBar`         | `routes/BulkBar.tsx`    |
| A form that creates or edits something of the list      | `Drawer`          | `routes/Drawer.tsx`     |
| Secondary actions of a row, or seldom used tools        | `MoreMenu`        | `routes/MoreMenu.tsx`   |

## The page header

The top row of every signed-in page holds the page's title on the left and the account menu on
the right (`AppLayout`). A page puts its title there with `PageHeader`, which renders its one
`h1`; nothing else goes above the page's content.

```tsx
// A page of its own (Users, Home, an administration page): the title and its main button.
<PageHeader
  title={t('admin.webhooks')}
  actions={canManage ? <Button onClick={() => setCreating(true)}>{t('admin.webhooksPage.add')}</Button> : null}
/>

// A page inside something: the breadcrumb is the title, the project name (the h1) in bold.
<PageHeader
  parents={[<Link key="p" to="/projects">{t('designer.projects')}</Link>]}
  title={<Link to="/projects/$projectId" params={{ projectId }}>{project.name}</Link>}
  current={tabLabel(tab)}
/>
```

The two sit side by side in a flex row, so the account never covers the title (it used to be laid
over the page's first line). A page that does not use `PageHeader` still works: the row then has
only the account. The work screens (interview, review, My device, print) use it too: the
breadcrumb's last step is the case, as the `h1` marked `aria-current="page"`, and what used to
be a header card (timers, language, saved) is one slim line under the row. `noPrint` keeps the
header out of a printout.

The breadcrumb keeps one line, and its last step (the `h1`, e.g. "Case HH0031") is not cut
while anything else can give way: the steps before it are cut short first ("Household Su…"),
then folded from the first one ("Projects") into a single "…" whose title names them; a name
beside the title (the respondent) is cut short only after that. Do not pass a `title` to a
parent link: `PageHeader` names a cut or folded step itself. A work screen under ~1024 px uses
the phone pattern ("‹ Case HH0031"). A page with a back link, a title and one subtitle (print
forms, print slips) puts "← Back" in `icon`, the subtitle in `aside` with `min-w-0 flex-1
basis-0 truncate` and its text in `title`, and its button in a bar under the row.

### The side panel (wide screens)

- **Sections fold.** Projects and Administration list their pages under them; a chevron button
  beside each (`aria-expanded`, "Show/Hide the pages of …") shows or hides them. A section is open
  while one of its pages is shown, folded otherwise, unless the person opened or closed it (kept on
  the device, `ws.nav.sections`).
- **Every page has its icon**, the sections' pages too (a project: a clipboard; each
  administration page its own, `ADMIN_ICONS` in `AppLayout.tsx`). New icons go in `icons.tsx`.
- **Hover:** a clear lighter band (`bg-sidebar-fg/15`) and white text; the open page is the
  accent pill (it brightens on hover), an open sub-page a band with a white line on its left (not
  the band alone, which hover also shows). Text is at least 12 px.
- **Only the list scrolls**: the logo stays at the top and the foot at the bottom; the list has a
  thin scrollbar in the panel's colours (`nav-scroll` utility) and room for the focus ring.
- **The toggle** (compact to a rail / keep open): a round white tab (28 px, «‹» / «›», no text)
  centred on the panel's right edge at the logo's height. It is `fixed`, so the panel's clipping
  does not cut the half that sticks out, and follows the panel's width (the rail, or the panel
  open over the content while pointed at). Its focus ring is the accent colour, seen on both sides.

### Page loading

`PageLoadBar` (in the root route): a 3 px accent bar across the top of the window while a page
loads (its code and route data) or waits for the first data of what it shows. It shows only
after 150 ms (a quick page shows none), never for refreshes of data already on screen (live
dashboards, polling), fills and fades when done, and stands still with reduced motion. It is
decorative (`aria-hidden`): the parts that wait say so themselves (`aria-busy`).

### A page that fails

A page that throws while it loads or draws shows `RouteError` (`routes/RouteError.tsx`, the
router's `defaultErrorComponent`) in its place, inside the application's frame: "This page could
not be shown", in the interface's language, with "Try again", the way back to the page's project
(or home) and the error's text folded under "Technical details". It is loaded with the router
and uses no staff component, so it shows also when loading the page itself failed, and on a
respondent's page (with "Try again" only). An address that leads nowhere is `NotFoundPage`.

### By width

- **Phone (under 640 px): one bar of about 56 px**, in the side panel's colours: ☰, the title,
  up to two icons, the avatar. ☰ (`aria-expanded`) opens the side panel itself as a drawer from
  the left (the same links as the open panel: Home, Projects and the projects, Administration and
  its sections; the "with WanSurvey" sub-logo at its foot). The focus goes into it and stays
  there; Escape, ×, a click beside it or following a link close it, and the focus goes back to
  ☰. The breadcrumb is "‹ parent" (the last of `parents`, named "Back to …") and the title;
  `current` is left out (the tabs say it). `actions` go behind a «⋯» in the bar, unless the page
  passes `phoneActions` (at most two named icons, or one short button), shown instead. The
  avatar opens the account menu, with sign out at its foot. Everything in the bar is 44 px tall
  at most (the project's name as a link: its 28 px line and 8 px above and below), so the bar
  stays 56 px on every page. A person waiting for a role has no
  navigation: the logo keeps its band.
- **Tablet (640–1024 px):** the account is only the avatar (sign out in its menu), and
  `actions` stay on the breadcrumb's line instead of wrapping to a row of their own (the
  designer's language, saved state, undo, redo and Publish; My device's state on a project;
  "New team").
- **From 1024 px** nothing changes.

```tsx
<PageHeader
  parents={[
    <Link key="p" to="/projects">
      {t('designer.projects')}
    </Link>,
  ]}
  title={project.name}
  actions={<DeviceStatusLink projectId={projectId} />}
  // A device with a dot in the state's colour, named "My device · Online · 0 to send".
  phoneActions={<DeviceStatusLink projectId={projectId} icon />}
/>
```

`phoneActions={null}` shows nothing in the bar (the actions live elsewhere on a phone).

## Long lists in blocks, side panes as a floating button

- `useShowMore(total)` and `ShowMoreButton` (`routes/ShowMore.tsx`): the first 20 rows and a
  "Show 20 more (35 left)" button, for lists that are not paged by the server.
- `SideDrawer` with `float="Callbacks (2)"`: folded, the pane is a floating button at the bottom
  right (not a rail), so the content keeps its width; it opens above the button and can still be
  kept open as a column (the calls screen's "My callbacks").

## Tabs on one line

`OverflowTabList` replaces a wrapping `Tabs.List` of first-level tabs. Mark the seldom used tabs
`rarely: true` (on a project: People and Project settings): they live in "More ▾" unless open. The
last tabs that do not fit go there too; the open tab is always in the row. A phone folds the
same way (a row that only scrolled sideways hid its last tab at the edge). `sub` gives second-level pills (the questionnaire designer's topics, in the
row of Design / Settings), and an item's `badge` (a count) shows after its label in the row.

```tsx
<OverflowTabList
  label={t('cases.tabs.label')}
  value={current}
  onSelect={(v) => setTab(v as ProjectTab)}
  items={tabs.map((x) => ({
    value: x,
    label: tabLabel(x),
    rarely: x === 'people' || x === 'settings',
  }))}
/>
```

**A tab is never cut.** It is in the row whole or in "More"; every tab list uses `OverflowTabList`
(second-level ones with `sub`: Cases, Supervision and Distribution sections, the designer's
topics), not a bare `Tabs.List`. A count that goes with a tab's `badge` also goes in its
`menuLabel`, so it is not lost under "More". On a touch screen (`pointer: coarse`) the `sub` pills
and their "More" are 44 px high.

- `trailing` puts a link at the right end of the row (the designer's "Distribution →"): it stays
  there only when every tab and it fit, otherwise it is the last entry of "More" (its `hint` under
  it).
- `minFit` (for a row that shares its line with other things, as the designer's topics beside
  Design / Settings): the row's minimum width is what the open tab and "More" need, so a parent
  with `flex-wrap` moves it to a line of its own rather than squeezing the open tab. The parent's
  slot must not have `min-w-0`.
- End-to-end, `expectWholeTabs(page)` (e2e/helpers.ts) checks that no visible tab of the page is
  cut and returns their names.

## A list: FilterBar, table, BulkBar

```tsx
<FilterBar
  search={{ value: q, onChange: setQ, label: t('team.search') }}
  active={[
    ...(status ? [{ id: 'status', label: t('team.status'), value: t(`team.s.${status}`), onRemove: () => setStatus('') }] : []),
  ]}
  count={t('team.count', { count: rows.length })}
  actions={
    <>
      <Button size="sm" onClick={() => setInviting(true)}>{t('team.invite.open')}</Button>
      <MoreMenu label={t('team.moreTools')} entries={tools}>
        <span aria-hidden="true">⋯</span> {t('ui.more')}
      </MoreMenu>
    </>
  }
>
  {/* The filters, as they were: label + control. They show in the floating panel. */}
  <label className="flex flex-col gap-1 text-sm">
    <span className="font-medium">{t('team.status')}</span>
    <select className={controlCls} value={status} onChange={(e) => setStatus(e.target.value)}>…</select>
  </label>
</FilterBar>

<table>…</table>
<nav>…pagination…</nav>
<p className="text-xs text-slate-600">{/* footnotes of the table, e.g. hidden personal data */}</p>

<BulkBar
  count={selected.size}
  label={t('cases.list.selectedRegion', { count: selected.size })}
  onClear={() => setSelected(new Set())}
>
  <span className="font-semibold">{t('cases.list.selected', { count: selected.size })}</span>
  <Button size="sm" onClick={assign}>{t('cases.list.assign')}</Button>
  <button type="button" className={smallBtn} onClick={unassign}>{t('cases.list.unassign')}</button>
</BulkBar>
```

- **Search**: always in view; its label is the placeholder and its accessible name.
- **A filter with a default** other than "any" (the review queue's Status, "Waiting for
  review") goes in the panel like the rest; its chip shows only while it differs from the
  default, and removing the chip puts the default back.
- **Filters**: the controls keep their state where it was (the screen's own `useState`, the
  address); the bar only shows and hides them. Each filter that is on gets a chip with a
  "Remove filter: Status Assigned" button; "Filters · 2" says how many are on. A chip without
  room for "Label: value" shows just the value («Sin verificar»), never a word cut in the middle;
  the whole of it is in its title and read by screen readers. The panel floats
  over the list (it does not push it), takes the focus when it opens, closes with Escape (focus
  back to the button), with the button and with a click outside; under 640 px it is full width.
- **Filters under 900 px (phone, tablet)**: the same panel opens as a **sheet from the bottom**
  (a modal dialog over the dimmed page): header "Filtros" with ✕, the controls one under the
  other at the whole width and 44 px tall, and a fixed footer with **Limpiar** (turns every
  chip off) and **Hecho · 12 casos** (the bar's `count`; just "Hecho" without one). Decision:
  the filters **still apply the moment they change**, as on a wide screen, so the list behind
  is already filtered and the footer only closes; there is no "Aplicar" step to forget, and
  screens need no draft state. Tab stays in the sheet; Escape, ✕, "Hecho" or a tap on the
  dimmed page close it and the focus returns to "Filtros". The chips stay in the bar. On a phone
  the search takes a line, "Filtros", the count and the tools the next, the chips the one
  after; a bar that shares a line with a title (Métricas, Resultados, the review queue) drops
  under it. Nothing changes from 900 px up. e2e: `closeFilters` presses "Hecho" when the panel
  is a sheet (`data-sheet`).
- **Figures above a list** that filter it (the case states) are a strip of pills: the name and
  the number; the definition goes in `title`.
- **Rows** stay on one line (`whitespace-nowrap` cells; the table scrolls sideways).
- **Notes about the table** (hidden personal data, how a pool works) go under it, small.
- **BulkBar**: only while rows are ticked; fixed at the bottom between the side panel and the
  edge; a region named "3 cases selected"; it keeps its height free after the list so the last
  row and the pagination stay reachable. Put it after the pagination. Actions that work on the
  whole list without a selection (assign every free case by the rules, share them out) go in the
  toolbar's `MoreMenu`.
- **BulkBar under 900 px**: one line of about 56 px, above the safe area: ✕, the `label` ("3
  casos seleccionados") and "Acciones ▴", which opens all the `children` in a panel above the
  bar (one under the other, full width, 44 px tall; Escape or a click outside closes it, a
  dialog opened from an action keeps it open). With `primary` (optional) the line shows that
  action and a "⋯" for the rest instead; `primary` shows only there, so keep the same action in
  `children` for wide screens. The spacer still keeps the bar's height (plus the safe area) free
  under the list.

## The project's state on every tab

Under a project's title, on every tab, one line says its state (`ProjectStateBar`,
`analysis/ProjectStateBar.tsx`): a badge (Draft, In the field, Closed, Archived), what it means
in a sentence ("Closed on 13/12/26: no more interviews are done; the data stay available…") and,
for whoever runs the project, a link to where it changes (Settings → Project status, where each
move asks first). A draft's next step is the setup banner under it: the steps left, or "All
set: fieldwork still has to be opened" with a link to the Open step. The dashboard follows the
state: "Live fieldwork" with its "Live" badge only while fieldwork is open, a preview title in a
draft and "Fieldwork ended" after it; only open fieldwork is measured against its pace, so a
draft or a closed project has no late quota cells and no pace risks.

## Grids of cards: the dashboard

A grid of cards (the project's live dashboard) never makes the page wider than the screen:

```tsx
<div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-4 lg:grid-cols-2 [&>*]:min-w-0">
  <Card>…</Card>
  <Card className="col-span-full">…a wide table…</Card>
</div>
```

- As many columns of 320 px or more as fit: one on a phone, two on a tablet. From 1024 px the
  columns the screen chose (here two, as before).
- `[&>*]:min-w-0`: a card is as wide as its column, whatever it holds; a table in it scrolls
  inside its card (or turns into cards, with `DataTable`).
- A card across the whole grid takes `col-span-full`, not `col-span-2`: with one column,
  `span 2` adds a column and widens the page.

**A section's title and its FilterBar** (Results, Metrics) sit side by side from 1024 px and,
narrower, the title on top and the bar under it at full width (`flex-col … lg:flex-row`, the
bar `w-full lg:w-auto lg:flex-1`), so the bar is not squeezed into a column beside the title.

## Tables: DataTable

`DataTable` (`routes/DataTable.tsx`, on top of `TableScroll`) draws a list of records from
declared columns, and fits it to the screen:

| Width            | What it shows                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1024 px and more | The table with every column, as the other tables.                                                                   |
| 768–1023 px      | The table without the columns of priority 3.                                                                        |
| 600–767 px       | The table without the columns of priority 2 and 3.                                                                  |
| under 600 px     | `mobile: 'cards'` (default): one card per row. `mobile: 'scroll'`: the table (priority 1 only), scrolling sideways. |

In the table the first column (`sticky: 'start'`), the tick boxes and the actions column stay in
view while the rest scrolls, each with a shadow on the side that has more to see. Under 1024 px,
**when the table with its actions whole would not fit** (it would scroll sideways), the main
action in the fixed actions column is **at most 8 rem wide**: a longer text ("Assign a role") is
cut with «…» and is whole in the button's `title`, so one row's button does not widen the column
over the data of every row. When it fits (the device's cases, the paper differences on a
tablet), the action is whole: «Iniciar entrevista», not «Iniciar entre…». DataTable measures
the table's narrowest width (`min-content`) with the caps lifted, again when its box or its
rows change. A column whose value is the same placeholder in every row (a personal field shown
as «hidden») should take priority 3, so it is the first to go and leaves the room to the
columns that say something (the cases list does this). A row with several actions keeps one in view there and
puts the others in its «⋯» (the paper differences: _Keep first_ visible, _Use second_ and
_Other value…_ in «⋯» under 1024 px). An action only a few rows have goes into «⋯» on a tablet
(the users' _Assign a role_, the first entry of «⋯» there), so the column stays narrow for all. **What a
narrow screen leaves out** shows under its row, as label and value, with the row's
"More data" button (⌄) in the actions column. We chose that over sending it to the detail
because not every list has a detail, and the data stays one tap away, in place. Keep
what the detail already shows at priority 3, and anything needed to choose the row at
priority 1.

**Cards** (under 600 px): on top, the title (the sticky column, or `card: 'title'`) and the
status (`card: 'status'`); the tick box on the left and «⋯» on the right, both 44 px; then
up to three label/value pairs from the other columns of priority 1–2 (`card: 'hidden'` keeps
one out), or the screen's own `card(row)`; the other columns (beyond three, or of priority 3) go under the card's
"More data" (⌄); last, the main action, full width. The list is a
`ul` named by `label`, and each card a `li` named by `rowLabel`.

**Every card shows its main action** (R2), not only «⋯». It is `primaryAction` when the row
has one in the table too; otherwise `cardAction(row)`, drawn **on the card only**: in the table
it stays the first entry of «⋯», so a button in every row does not widen a tablet's fixed
actions column over the status. The users list shows _Cambiar roles…_ (_Asignar un rol_ for
someone waiting, its `primaryAction`), the project's people _Cambiar rol_, the questionnaires
_Abrir en el diseñador_ (a feedback point _Editar las preguntas_) and the personal web links
_Copiar_. Give it an `aria-label` with the row's name ("Cambiar los roles de Ana"). **The
exception:** a row whose only action deletes or removes it (the goals: _Quitar_) has no main
action on its card; a full-width delete one tap away on every card invites mistakes, so it
stays in «⋯».

**Cells** take at most two lines and are cut with «…»; the whole text goes in the `title` (a
cell that is a string or a number, or the column's `title(row)`). Give a long column a
`maxWidth`, so it wraps instead of widening the table.

**When to use which**:

- **`'cards'`**: lists of things to act on, one at a time (cases, people, teams, keys, links).
  Each row is read on its own.
- **`'scroll'`**: tables meant to be read across or compared by column (cross tables,
  per-question counts). The first column stays fixed.
- **Many figures per row** (the interviewer metrics): `'cards'` all the same, with priorities.
  The three figures that say most come first and are priority 1 (a card's three pairs:
  completes, per hour, mean length); a few more are priority 2 (in view on a tablet); the rest
  priority 3, under "More data". A figure flagged in some row is at least priority 2, so a
  tablet does not hide it. A heading that sorts (a button with ↓/↑) gives its plain name in
  `label` (the card's and the folded row's label) and the order in `sort` (`aria-sort`); on a
  phone, with no headings, the order is chosen in two selects above the cards.

```tsx
const columns: DataColumn<Team>[] = [
  { id: 'name', header: t('teams.name'), sticky: 'start', maxWidth: '16rem', cell: (r) => r.name },
  { id: 'state', header: t('teams.state'), card: 'status', cell: (r) => <Badge>{r.state}</Badge> },
  { id: 'leader', header: t('teams.leader'), cell: (r) => r.leaderName ?? '—' },
  { id: 'size', header: t('teams.size'), align: 'end', cell: (r) => r.members.length },
  { id: 'members', header: t('teams.members'), priority: 2, maxWidth: '28rem', cell: names },
  { id: 'created', header: t('teams.created'), priority: 3, cell: (r) => dateTime(r.createdAt) },
];

<DataTable
  label={t('teams.title')}            // caption, scroller and list of cards
  rows={rows.slice(0, more.shown)}    // long lists in blocks (useShowMore), outside
  rowKey={(r) => r.id}
  rowLabel={(r) => r.name}            // names the card, its tick box, «⋯» and "More data"
  rowProps={(r) => ({ 'data-team': r.name })}
  columns={columns}
  primaryAction={(r) => <Button size="sm" onClick={() => open(r)}>{t('teams.open')}</Button>}
  moreActions={(r) => [{ type: 'item', id: 'edit', label: t('teams.edit'), onSelect: () => edit(r) }]}
  moreLabel={(r) => t('teams.actionsFor', { name: r.name })}  // default "Actions for {name}"
  selection={{ selected, onChange: setSelected }}             // then a BulkBar
  empty={<p className="text-slate-600">{t('teams.none')}</p>}
/>
<ShowMoreButton more={more} />
```

- Table or cards is chosen in script (`useMedia`), so the rows are drawn again when the width
  crosses 600 px: keep a row's dialog **outside** the cells (state on the screen, not in the
  row), or it closes on rotating the phone. The work list does this with _Start an interview_:
  the row's `StartInterviewButton` starts at once when there is nothing to choose, and otherwise
  calls `onChoose(target)`; the screen keeps `target` in its state and draws
  `StartInterviewDialog` (`cases/CaseInterviews.tsx`). The same for a form a row opens (the third
  value of a paper difference is typed in a `Dialog`, not in the cell).
- **The row's own card** (`card(row)`): when a row reads better as one line than as pairs
  (the workload's figures, a queue's "who · mode · length", "old → new" of an answer change),
  give the card's body; the title, the status and the main action stay where they are.
- **Several actions for a row**: give one `primaryAction` and the rest in `moreActions` under
  1024 px (`useMedia('(max-width: 1023px)')`); from 1024 px the main action may be a group.
- **An open «⋯» survives the change of table and cards.** DataTable keeps which row's menu is
  open (by `rowKey`) and passes it to the row's `MoreMenu` (`open` / `onOpenChange`): when the
  width crosses 600 px the row becomes a card (another button), and the menu opens again under
  the card's «⋯». A `MoreMenu` elsewhere that may be drawn again while open does the same.
- `rowProps` may carry a `className` that overrides the row's background, with `!`
  (`bg-indigo-50!`: the row the keyboard is on in the review queue).
- `selection` ticks one box per row (Shift+click ticks a range) and the heading's box ticks every
  row shown. The selection is the screen's (a `Set` of `rowKey`s), for its `BulkBar`.
- `details(row)` folds what is seldom read **at every width** under the row's "More data" (⌄),
  after the columns a narrow screen leaves out: label/value pairs, each
  `<div className="contents"><dt>…</dt><dd>…</dd></div>` (the fieldwork dates and the last
  activity of a project on Home). Use it instead of a column that would widen the table on a
  computer.
- `card(row)` replaces the label/value pairs of a card with the screen's own body: the quotas of
  the dashboard show their bar and one line ("16 de 150 (11 %) · faltan 134 · máximo 150").
- `className` is the frame (a white box with a border by default; `''` for none, inside a
  `Card`); `tableClassName` goes on the `table` (e.g. a `min-w-[40rem]`).
- **Where it is used:** the cases on "My device", teams, the projects of Home, the dashboard's
  quotas, the exports, the personal links of a web outreach, the project's questionnaires (with
  its feedback points, one list of two kinds of rows) and the goals. The goals keep their ✕ on
  a computer's row (`primaryAction` from 600 px) and put "Remove" in the card's «⋯» on a phone
  (`moreActions` under 600 px). The interviewer metrics are one card per interviewer on a
  phone. The cross tables of Results stay plain scrolling tables (`TableScroll`) with their
  first column fixed: they are read across and compared by column.
- Ids for end-to-end tests: `data-testid` goes on the table or the list of cards,
  `rowProps` on each `tr` or `li` (`data-view` says which: `table` or `cards`).

**A row's details that unfold** (the activity log): a button in a cell opens them, and
`expanded(row)` returns them while open (`null` closed). They are drawn under the row across the
whole table (kept at the scroller's left edge), or at the foot of the card on a phone, so a long
panel is never squeezed into one column or cut at two lines.

The activity log uses **cards** on a phone, not `'scroll'`: each entry is read on its own (who,
what, when), never compared down a column, and a five-column log scrolled sideways on a phone
leaves the details out of view. The card's title is what was done; under it who and when, what
it was about, and the details one tap away (_View details_, with the raw JSON).

## Roles: one role at a time

A matrix of permissions by role (seven roles) does not fit under 1024 px. There
`admin/RolesPage` shows **one role at a time**: a "Role" picker (owners and administrators
read "(every permission)", fixed), its "Defaults" button, then the permissions grouped by area
as **switches** (`<input type="checkbox" role="switch">`), each row the switch's 44 px target.
The areas fold as in the matrix, with the role's count in each (`2/5`). From 1024 px the matrix
stays, with 44 px cells.

Both views share the screen's draft, the folded areas and the confirmation before saving (which
points out a sensitive permission given), so turning a tablet does not lose a change. A switch
is named as the matrix's tick box (`Reviewer: See personal data`, plus "(changed)").

## Only the project's modes, only to who can act

A setting, warning or figure that belongs to a mode shows only in projects that run that mode
(`modes.ts`: `usesMode`, `projectModes`; a project with no modes stored runs them all, as the
API's setup checks read it). A face-to-face and web project is not told that its interviewers
cannot start for want of a legal basis for calls, and its overview has no "Callbacks due now".
The project settings list the topics of its modes and name the others in one note ("Modes this
project does not use: Phone, Paper"); translation fields follow the project's languages; a mode
filter of the project's data offers its modes (and one already chosen). Calls: the callbacks
figures, handing bounced e-mails to the phone. Visits: the devices card. Unassigned cases: phone
and face to face only (`assignsCases`).

Advice about configuration ("set the fieldwork dates", "set a retention period") is for who can
change it (`projects.update`), with a link to the setting. Someone who only reads the project (a
client) gets the fact, as information, or nothing.

## Row actions: MoreMenu

```tsx
<td className="text-right">
  <MoreMenu label={t('team.actions', { name: m.name })} entries={entriesFor(m)} />
</td>
```

A bare "⋯" named after the row ("Actions for Ana Pérez"). Entries are `MenuEntry` items
(`ui/Menu.tsx`, the same menu as the questionnaire and user actions): arrows, Home/End and
the first letter move, Enter picks, Escape closes; picking or Escape returns the focus to "⋯".
With visible text (`children`), start `label` with that text.

## Create forms: Drawer

```tsx
{creating ? (
  <Drawer
    title={t('analysis.exports.new')}
    onClose={() => setCreating(false)}
    footer={<Button type="submit" form={formId}>{t('analysis.exports.run')}</Button>}
  >
    <form id={formId} onSubmit={…}>…</form>
  </Drawer>
) : null}
```

The modal `Dialog` laid out against the right edge (full screen on a phone): focus trapped,
Escape and ✕ close it, focus returns to the button that opened it, named by its title. Use it
instead of a form card above the list or a form at the bottom of the page. `wide` makes it up to
48rem wide instead of 28rem, for a form with a table (the sample import's column mapping).

## Dialogs and drawers on every width

- **Phone (under 640 px):** every `Dialog` and `Drawer` takes the whole screen (`100dvh`, inside
  the safe areas): the title and a ✕ stay at the top, the body scrolls on its own, and `footer`
  stays at the bottom. The ✕ is always there on a phone (named by `closeLabel`, or "Close").
- **Tablet and up:** a dialog in the middle is at most `100dvh - 2rem` high and scrolls inside,
  so its `footer` is always in view.
- **The focused field is never under the bars.** A dialog in the middle keeps scroll padding as
  tall as its sticky title and footer (measured, as they change height), so a field the keyboard
  moves to scrolls clear of them (WCAG 2.4.11). A piece put in a dialog needs nothing for it.
- **The actions go in `footer`,** not at the end of the body, where a long body hides them. A
  form's submit button there links to it with `form="<form id>"` (see `DistributeDialog`). A
  piece that has its own buttons and is put in a drawer by another screen (the sample import,
  `ImportTab` in `SamplingTab`'s drawer) gets the footer's element (`footer={el}`, from a `ref`
  state on an empty `div` in the drawer's `footer`) and draws its buttons there with
  `createPortal`. A case's details close with _Close_ in the footer, and the details deactivating
  someone with _Cancel_ / _Deactivate_ there. A confirmation too (_¿Guardar estos permisos?_,
  closing fieldwork, signing out with cases on the device, revoking a key): its buttons are the
  `footer`, the main one last (on the right).
- **`stackFooter`** puts the footer's buttons one under the other at the whole width on a phone,
  the main one (the last) on top: for a confirmation whose buttons have long names or are more
  than two (_Quitarlos del dispositivo y cerrar sesión_). Without it they stay side by side, on the right.
  Only the drawing is reversed (`flex-col-reverse`): Tab and a screen reader go through them in
  the footer's order, _Cancelar_ first and the main action last, the same at every width.
- **In development, `Dialog` warns** (`console.warn`) when it has no `footer` and its body ends
  with a row of buttons: the body's last element, followed down through its last `div` or
  `form`, that holds only buttons (two or more), or a lone button right under the body's first
  level (a _Hecho_ under a message). A search form's _Buscar_ deeper down, a list or a table of
  buttons do not count, so it does not complain about those.
- **Turning the device or resizing the window closes nothing.** The `Menu` behind "⋯" follows
  its button (`anchor`) when the window resizes or the page scrolls; on Android the on-screen
  keyboard also resizes the window, so closing on `resize` would close a menu as one types.
- **Mount a dialog where it stays mounted at every width.** Not inside a table row, a card or
  any piece that is swapped for another at some width (a table that becomes cards under
  640 px): when the piece unmounts, the dialog goes with it, and turning a phone or a tablet
  closes it. Keep the open state and the `<Dialog>` in the list or the page, and pass the row's
  data to it.
- **Popovers stay on screen.** The ⓘ bubble (`InfoTip`) moves sideways when it would cross an
  edge of the window and opens above the ⓘ when there is no room under it.

## Forms on a phone and a tablet

- **One column under 640 px.** A row of fields (`flex flex-wrap items-end gap-3`) adds
  `max-sm:flex-col max-sm:items-stretch`, so a reason or a name never shrinks beside a number
  until it is a few pixels wide; a `grid sm:grid-cols-2` already stacks.
- **No field leaves its card.** A select sized by its options (`controlCls w-auto`) adds
  `max-w-full` (not in `controlCls` itself: it would beat a caller's `max-w-[…]`), and `Field`
  (`routes/ui.tsx`) is `w-full min-w-0`: an input's own width (about 20 characters) no longer
  pushes past a narrow grid column. A `<fieldset>` is `min-w-0`: by default it is never narrower
  than its content.
- **A table of inputs becomes cards.** The import's column mapping is a table from 640 px; under
  it each row is a card (the column's name and _Personal_, the examples, then _Becomes_ at the
  full width, then the field's name and type). Done with `max-sm:` classes on the same
  `table`/`tr`/`td`, so the labels and test ids stay the same.
- **Choice cards** (`Choice` in `cases/samplingControls.tsx`): one per row on a phone, two on a
  tablet, as many as fit from 1024 px; at least 48 px high.
- **Steps on one line** (the sampling selector's index): the four steps on a wide screen; under
  1024 px a button «Paso 2 de 4 · Diseño ▾» that opens the list of steps, and the checks reduced
  to their sign and number on a phone. It is `sticky` in the flow, so it keeps its own height,
  and the layers' `scroll-mt-20` keep a title out from under it.
- **Topics down the side become a selector under 1024 px** (project settings): «Sección: … ▾»,
  a native `<select>` with an `optgroup` per group, so the form takes the whole width. The
  vertical tabs come back from 1024 px.

## Work first: the question before its context

On the interview page, in the preview's interviewer frame and in the call form, the work comes
first under 1024 px (R9):

- **`CaseDetails`** (`interview/side.tsx`): the case's sections, sample data and answers so
  far. From 1024 px a column at the left of the question (the interviewer can hide it with
  "Hide case details"); under 1024 px it goes below the question, folded behind one line
  «▸ Datos del caso · Sección: Filtro · Norte (1) · Lima» that opens it in place. It is put after
  the question in the page, so it is also read and reached after it; `lg:order-first` brings it
  to the left when wide. `fold="frame"` folds it by the preview frame's width (a container
  query, 48 rem) instead of the window's.
- **The call form** (`cati/CallsTab.tsx`): the number, Call, the script and the outcomes first;
  under 1024 px the case's data and the earlier calls go to the end of the form, each folded
  behind a line (`Fold`).
- **Only CSS decides** which layout applies (`max-lg:hidden`, `lg:hidden`, `sm:hidden`…), never
  a `useMedia` that swaps one tree for another: turning a tablet then keeps open what was open
  (the note dialog, the case details, the "⋯" with "Suspend and leave"). The preview's
  "Set up the test ▸" fold works the same way.
- **A bar fixed at the bottom keeps its room (R10).** On a phone the interview's Note, Pause
  and «⋯» are one line fixed at the bottom, clear of the home indicator
  (`env(safe-area-inset-bottom)`), with 44 px buttons. Its height, measured, is in
  `--ws-bottom-bar`: the page pads its bottom by it, and the runner's Back and Next (sticky on
  a touch phone) stand just above it.
- **Keyboard hints are not shown on a touch screen:** they carry the common `data-kbd-hint`
  attribute (see «Responsive base»), or a `kbd`; some still have a local
  `pointer-coarse:hidden [@media(hover:none)]:hidden`, which does the same.
- **CATI outcomes are 48 px tall** on a touch screen (`pointer-coarse:min-h-12`).
- **Paper forms:** the date and duration written on the form (`PaperMeta`, optional) come
  **after** the question and the case details, under a heading «Del formulario en papel»; in a
  scanned form's second round the cut-out of the scan stays right above the question. A clerk
  on a phone sees the question to key without scrolling.
- **"Picks up where it stopped"** (the card shown when an interview is taken up again) is one
  line on a phone: its title, an ⓘ with where it stopped, how long ago and the last note, and
  a 44 px ✕ named «Seguir aquí» (with an answer already given, «Ir a la última pregunta
  respondida» goes under it). From 640 px it is the card with all of it in view.
- **The preview's frames on a phone:** the fake window's three dots are left out, and the
  interviewer's header (case, mode, saved) is one short line without the timers (always 00:00
  there) when its frame is narrower than 28 rem.

## The questionnaire designer on a phone and a tablet

The work comes first: the item being edited takes the room, the outline waits beside it or behind
a button (`designer/OutlinePane.tsx`).

| Width        | The outline (`useOutlineLayout`)                                                             |
| ------------ | -------------------------------------------------------------------------------------------- |
| From 1024 px | As before: a pinned column of 22 rem, or the rail along the side panel (`SideDrawer`).       |
| 768–1023 px  | Docked: a column of 15 rem (240 px) beside the editor, always there, sticky while scrolling. |
| Under 768 px | "Outline · A2_AGE ▾", a button above the editor; the editor takes the whole width.           |

- **The sheet.** The button opens the outline in a `Dialog side` (the whole screen on a phone,
  title and ✕ at the top). It starts on the selected row; tapping a row (`Outline`'s `onPick`)
  opens it and closes the sheet, the arrows move without closing it, Enter goes to the editor.
  Alt+O opens and closes it as it does the rail.
- **Options are cards on a phone** (`OptionsEditor`, the same table with `max-sm:` classes):
  the code and the label stacked, each with its name, then one row of 44 px buttons: the flags
  (⊘ ✎ ⇥), then ↑ ↓ ✕. From 640 px it is the table.
- **A condition is a card when its builder is narrow** (`ConditionBuilder`): its parts one under
  the other at the full width, ✕ at the top right. A group is ruled off on top instead of
  indented, so nested groups do not narrow their conditions. It is a **container query**, not a
  screen width: the builder's root is `@container` and the classes are `@max-[36rem]:`, because
  on a tablet the editor beside the docked outline (about 510 px) and a drawer (the fieldwork
  rules) are as narrow as a phone. Use the same for any part drawn both in a wide page and in a
  narrow pane.
- **Versions** are a `DataTable` (one card per version on a phone, download and retire in its
  «⋯»). **A difference between two versions** is a card on a phone: the field, then the older
  version and "→ Current draft", each whole. The translations' import preview is a `DataTable`.
- **The questionnaire's name** in the phone's bar is text cut with "…" (an input cannot end in
  "…"); tapping it turns it into the field, which then has the bar to itself until Enter, Escape
  or leaving it. The designer passes `phoneBack={false}` to `PageHeader`: no "‹" before the name
  (☰ leads to the project), so the name keeps the room. From 640 px it is the field, as before.
- **The phone's bar holds two actions beside the name**, so the name keeps about ten letters:
  Publish (`PublishIcon`, named "Publish": the word left the name five letters) and «⋯»
  (`HeaderMore`, named "Questionnaire tools") with undo, redo and the content language. Undo
  and redo carry `data-keep-open`, so the panel stays open to press them again (when one runs
  out, the focus moves to the other, or to «⋯»). Before them, the save state is a small sign in
  its colour and shape (an amber dot not saved yet, a grey ring saving, a red "!" on an error or
  conflict), named by its words, and only while it is not "saved". From 640 px the language, the state, undo, redo and "Publish…" are on the breadcrumb's line.
- **The editor's title row** (`EditorHeader`): the item's type and code are never cut in the
  middle of a word. When the editor is narrower than 28 rem (a container query: a phone), the
  arrows, comments and «⋯» take the first line and the type and code a line of their own under
  it; the type wraps between words if it must, and only a very long code is cut with "…" (whole
  in its title). Wider, it is one line as before.
- **The flow map's ▾** (a section, block or roster) sits inside its card, on the title's line,
  and is 44 px on a touch screen.
- **The save conflict** asks for a choice and has nothing to go back to: `Dialog`'s `noClose`
  shows no ✕ at any width (Escape does nothing either); its two buttons are in `footer`.
- The publish and library dialogs keep their buttons in `footer`, in view while a long body
  scrolls.

## Long explanations: FoldedHelp

A paragraph of grey help that is always on screen goes in `FoldedHelp` (`ui/fields.tsx`):
one line with an (i) in front; a click unfolds the whole text. The text stays in the page, so an
`id` on it still works for `aria-describedby`. Do not put it inside a `<label>` (it is a
disclosure); important warnings stay as they are.

```tsx
<FoldedHelp id="settings-expiry-help" className="max-w-prose">
  {t('cases.settings.expiryRule.help')}
</FoldedHelp>
```

Inside `FoldHintsContext` (the designer sets it), every `Hint` longer than 90 characters folds
the same way.

## Long help: an ⓘ

A page's introduction, or the help of a card, goes behind an ⓘ beside its title instead of a
paragraph above the content: `InfoTip` (`cases/samplingControls.tsx`) with `text`. Beside a
page title, pass it as `PageHeader`'s `aside` with `align="start"`. Notices that matter (read
only, a warning) stay in view, small. The bubble keeps 8 px from the window's edges, measured
again when the window, the bubble or its line change size (a drawer turning full screen, a
touch screen's larger buttons, another language).

```tsx
<PageHeader
  title={t('team.title')}
  aside={<InfoTip id="team-intro" term={t('team.title')} text={t('team.intro')} align="start" />}
/>
```

## Status messages: useNote

A message shown after an action ("Settings saved.", "11 personal links made.", an error) is kept
as its translation key and values, not as finished text, and written out when the screen is
drawn: if the user changes the language, the message follows. `useNote` (`i18n-messages.ts`) is
`useState` for it; `text` is already in the current language.

```tsx
const [message, setMessage] = useNote();
// …
onSuccess: (r) => setMessage({ key: 'cawi.links.made', vars: { count: r.links } }),
onError: (e) => setMessage({ error: e }), // written out with localiseError
setMessage(null); // none
// A value that is itself a note is written out too; `parts` joins sentences.
setMessage({ key: 'review.screen.done', vars: { status: { key: `interview.status.${to}` } } });
setMessage({ parts: [{ key: 'cases.list.assigned', vars: { count } }, { key: 'cases.list.skipped', vars: { count: skipped } }] });
// …
<p role="status" aria-live="polite" className="empty:hidden">{message}</p>
```

A callback that reports to its parent (`onDone`) passes a `Note`, not a string. Do not keep
`t(…)` in state (`useState(t('…'))`, `setMessage(t('…'))`): it freezes the language of the moment.
The end-to-end tests run in English and switch to Spanish only for each screenshot, so a frozen
message shows up in English in the pictures. `test/hardcoded-text.test.ts` fails on a `useState`
setter called with `t()` or `localiseError()`; the other rules on interface text are in
[`i18n.md`](i18n.md).

## Responsive base

The reference widths are a phone at **390 px** and a tablet at **820 px**; the desktop (1280 px)
must not change. `apps/web/src/styles.css` holds the global rules, so a screen gets them without
classes of its own:

- **The page never scrolls sideways.** `html` and `body` have `overflow-x: clip`, as a safety net
  only: `e2e/responsive.spec.ts` measures the content, so an element that sticks out still fails.
  A table that is wider than the screen scrolls inside its card (`TableScroll`), never the page.
  So does what is laid out at its size on paper: a paper form (`PrintPage`), the sheet of
  feedback slips (190 mm, an A4's printable width) and, on a phone, the cut-out of a scanned
  form beside the question to key (at its pixels' own size). The box of what is printed has the
  class `paper-form`, so on paper it is laid out whole; words are not broken `anywhere` in it.
- **Boxes may shrink below their content.** Grid cells (children of `.grid`) and the growing parts
  of a flex row (`.flex-1`, `.flex-auto`, `.grow`, `.basis-0`, `.basis-full`) get `min-width: 0`.
  A fixed-size part of a flex row (a button, a badge) keeps its own width: give a flex child that
  should shrink `min-w-0` or `flex-1`. Any utility (`min-w-fit`) wins over the global rule.
- **Long text breaks.** `body` has `overflow-wrap: break-word`; headings, paragraphs, list items,
  `dt`/`dd`, labels and legends `anywhere` (a long id, e-mail or URL), except in tables, whose
  columns would fold letter by letter. Opt out with `break-normal` where a word must stay whole.
- **Text for screen readers stays put**: `.sr-only` is placed at `left: 0` of its positioned box,
  so one in a table that scrolls in its card does not escape the card and widen the page.
- **Fields and media stay in their card**: `max-width: 100%` on `input`, `select`, `textarea`,
  `img`, `video`, `canvas` and `iframe`.
- **A closed overlay takes no room**: menus, popovers and drawers are unmounted when closed; one
  that stays in the page with `data-state="closed"` (a dialog, menu, listbox or tooltip role) is
  not drawn.

### Touch tokens

| Token            | Value           | Where                                                                                      |
| ---------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `--touch-target` | 2.75rem (44 px) | `@media (pointer: coarse)`: the least height of every pressable thing                      |
| `--text-min`     | 0.75rem (12 px) | `@media (pointer: coarse)`: `text-[10px]`, `text-[11px]`, `text-[0.6875rem]` and `eyebrow` |

- With `pointer: coarse`, buttons, tabs, menu items, options, `summary`, selects, inputs, file
  pickers (`label` around `input type=file`) and links styled as buttons (`a` with `inline-flex`
  or `rounded`) are at least `--touch-target` tall, their text in the middle (`inline-flex`,
  `items-center`, unless the link sets its own display). Icon-only buttons are as wide too: an
  SVG alone, or a glyph named by `aria-label`, bare or alone in an `aria-hidden` span (↑ ↓ ‹ › ×,
  the designer's ↶ ↷).
- A checkbox or radio is drawn at 20 px and never shrinks (`flex: none`), even when its label
  wraps; its label is the 44 px area to touch. A switch (`input role=switch`) keeps its own
  44 × 24 track: the label around it is the 44 px row.
- A text button or link set in a sentence (`underline`, like a link) keeps the line's height.
  An underlined action that stands on its own («Quitar los filtros», «Abrir usuarios», «← Volver»,
  «Marcar como atendido», a footer's links, the respondent's «Política de privacidad») takes
  the utility **`touch-link`**: with `pointer: coarse` it is `inline-flex`, `items-center` and
  `--touch-target` tall; on a computer it changes nothing. The markup cannot tell the two
  apart (a row of actions is often a `<p class="flex">`, a sentence is also a `<span>` or an
  `<li>`), so the component says it; `e2e/responsive.spec.ts` lists any underlined action that
  stands alone (no other words in its line box) and is under 44 px on the main screens. A
  `touch-link` that also sets a display utility (`inline-block`) adds
  `pointer-coarse:inline-flex`, which comes after it. A breadcrumb's steps and a title that is a
  link are 44 px tall on a touch screen too (PageHeader).
- **A row of fields that becomes a card** where the 44 px buttons would leave its texts no room:
  the variant **`row-card:`** applies under 640 px (as `max-sm:`) and, on a touch screen, when
  the nearest `@container` is narrower than 36rem (the options editor beside a tablet's docked
  outline, or a translation beside its original). A computer's 32 px buttons fit the same width,
  so its table stays. The labels the table had in its header show in each card
  (`hidden row-card:block`).
- The touch base has zero specificity, so a utility wins. A component that sets a smaller
  `min-h-*` on a control sets its touch height beside it (`min-h-10 pointer-coarse:min-h-12`, as
  the interview's answer options). The base does not use `!important`: it would also beat the
  deliberate `min-h-0` of a scrolling child and the sizes a component chooses for a finger.
- No text under `--text-min` on a touch screen: write `text-xs` (12 px) for new small text;
  the old `text-[10px]`, `text-[11px]` and `text-[0.6875rem]` grow to 12 px there. Paper forms
  and printed slips keep their print sizes (`text-[8px]`, `text-[9px]`).
- **Keyboard hints** (`kbd`, "Intro", "Mayús+Intro", a line of keys, "Atajos de teclado") are
  hidden with `@media (hover: none)`. `kbd` is hidden as is; mark any other hint with the
  attribute **`data-kbd-hint`** (`<span data-kbd-hint>{t('nav.nextKey')}</span>`), as the lines
  of keys of the review queue and the review screen. **Never put a key in a sentence** of the
  catalogue ("Callback due: case HH0011. Press N."): the sentence says what happened, and the
  key goes in a string of its own drawn in a `data-kbd-hint` span after it
  (`cati.callbackDue` + `cati.callbackKey`, `cati.interviewDone` + `cati.nextCaseKey`).

## End-to-end tests

`e2e/helpers.ts` has:

- `gotoTab(page, 'Project settings')`: opens a project tab from the row or from "More".
  Use it for every first-level project tab that may be under "More" (People, Project settings),
  and in loops over tabs.
- `designerTab(page, 'Versions')`: opens a topic of the questionnaire designer (under Design or
  Settings) from the row or from its "More".
- `openFilters(page)` / `closeFilters(page)`: open the Filters panel before using a filter
  control, and close it before clicking rows it may cover.
- `shot(page, name)`: with `SHOT_WIDTHS=390,820` the same screen is also taken at those widths
  **as a touch screen** (Chromium's touch emulation through DevTools: `(pointer: coarse)` and
  `(hover: none)` are true), so the pictures show the 44 px targets and no keyboard hints (R8).
  Playwright's full-page capture drops that emulation, so a full page is taken with a window as
  tall as the page (the window's own height while a modal dialog is open).
  Afterwards the size and the coarse pointer are put back. Chromium cannot give back the
  headless mouse's hover until the page is loaded again, so the helper rewrites the hover rules
  of the page's style sheets (`(hover: none)` never true, `(hover: hover)` always) until then:
  the rest of the test sees the keyboard hints and the names that include them ("Next case N").
  The scripts are told the same: with `SHOT_WIDTHS` set every page gets `desktopPointerShim`
  (`fixtures.ts`), whose `matchMedia` answers the pointer and hover queries as a computer would
  after the pictures (and tells the lists already made, such as SideDrawer's "open by pointing").
  The DevTools session of the pictures is one per page and **never detached**: detaching it made
  Chromium drop the network conditions Playwright set, so a test offline
  (`context.setOffline(true)`) was back online after its first picture.

`e2e/responsive.spec.ts` opens the main screens at 390 × 844 and 820 × 1180 (touch, Spanish),
each with its demo person, and checks that `document.scrollingElement.scrollWidth <=
innerWidth + 1` and that no element sticks out of the window on the right (unless a box of its own
that scrolls or clips holds it). A failure names the element that sticks out furthest and the
innermost ones that do (usually the cause). It also lists the underlined actions that stand
alone and are under 44 px (see "Touch tokens"; table cells and DataTable cards are the table's),
and a screen may measure its own targets (`touch`, with `expectTouch`). A new main screen goes in
its list.

Chips: `page.getByRole('button', { name: 'Remove filter: Team North' })`; the bar:
`page.getByRole('region', { name: '3 cases selected' })`.
