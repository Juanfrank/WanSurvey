import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Field } from '../src/routes/ui.js';
import { CheckField, NumberField, SelectField, TextField } from '../src/ui/fields.js';

// The markup of every form field look, recorded before the two component sets were merged:
// the merge must not change an element, id, association, aria attribute or class.
const noop = () => undefined;
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe('field markup', () => {
  it('Field (roomy look)', () => {
    expect(
      html(<Field id="email" label="Email" type="email" autoComplete="username" />),
    ).toMatchSnapshot();
    expect(
      html(
        <Field id="pw" label="Password" type="password" required minLength={8} defaultValue="x" />,
      ),
    ).toMatchSnapshot();
    expect(
      html(<Field id="n" label="Name" value="a" onChange={noop} disabled />),
    ).toMatchSnapshot();
  });

  it('TextField', () => {
    expect(html(<TextField id="t" label="Title" value="v" onChange={noop} />)).toMatchSnapshot();
    expect(
      html(
        <TextField
          id="t"
          label="Title"
          value="v"
          onChange={noop}
          mono
          placeholder="p"
          inputMode="numeric"
        />,
      ),
    ).toMatchSnapshot();
    expect(
      html(<TextField id="t" label="Title" value="v" onCommit={noop} hint="A hint" error="Bad" />),
    ).toMatchSnapshot();
    expect(
      html(<TextField id="t" label="Body" value={undefined} onChange={noop} multiline />),
    ).toMatchSnapshot();
  });

  it('NumberField', () => {
    expect(html(<NumberField label="Max" value={3} onChange={noop} integer />)).toMatchSnapshot();
    expect(
      html(<NumberField label="Max" value={undefined} onChange={noop} hint="h" error="e" />),
    ).toMatchSnapshot();
  });

  it('CheckField', () => {
    expect(html(<CheckField label="On" checked onChange={noop} />)).toMatchSnapshot();
    expect(
      html(<CheckField label="On" checked={false} onChange={noop} hint="h" disabled />),
    ).toMatchSnapshot();
  });

  it('SelectField', () => {
    const options = [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ] as const;
    expect(
      html(<SelectField id="s" label="Pick" value="a" options={options} onChange={noop} />),
    ).toMatchSnapshot();
    expect(
      html(<SelectField label="Pick" value="b" options={options} onChange={noop} hint="h" />),
    ).toMatchSnapshot();
  });
});
