# Logic language reference

Questionnaire logic is written once and runs the same way in every place it is evaluated: in the browser during a live interview, offline on CAPI tablets, and on the server when an interview is submitted. Most questionnaires are built in the visual rule builder (slice 4), which compiles rules into this language. Power users can also edit expressions directly.

Expressions are parsed to an AST and interpreted. Nothing is ever `eval`'d.

## Writing expressions in the designer

Every expression field offers suggestions as you type, as a code editor does: variables (with their question text), `case.` fields of the project's sample, the context names (`mode`, `index`, `interviewer.firstName`…), the functions below and the keywords. Ctrl+Space shows them on an empty word, the arrow keys choose, Enter or Tab take one and Escape closes the list. Nothing is suggested inside a quoted text or a number. The cleaning rules of a project take the same help, with the fields of the file.

## Values

`number`, `string` (`"…"` or `'…'`), `boolean` (`true`/`false`), dates as ISO strings (`"2026-10-12"`), codes (numbers or strings), arrays (multi-choice answers, roster columns) and `null` (unanswered).

Don't know and Refused are stored as `{"$special":"DK"}` and `{"$special":"RF"}`. Test them with `isDK(Q)` and `isRefused(Q)`.

## Operators

Lowest precedence first:

| Precedence | Operators                                                                        |
| ---------- | -------------------------------------------------------------------------------- |
| 1          | `or` (alias `\|\|`)                                                              |
| 2          | `and` (alias `&&`)                                                               |
| 3          | `not` (alias `!`)                                                                |
| 4          | `== != < <= > >=` (aliases `=`, `<>`), `in (…)`, `not in (…)`, `between a and b` |
| 5          | `+ -` (`+` also joins two strings)                                               |
| 6          | `* / %`                                                                          |
| 7          | unary `-`                                                                        |
| 8          | `^` (right-associative)                                                          |
| 9          | `Q[n]`, `R[n].X`, `case.field`                                                   |

Comparisons cannot be chained (`1 < Q < 5` is an error); use `Q between 1 and 5`.

The words `and`, `or`, `not`, `in`, `between`, `true`, `false` and `null` are keywords in any letter case (`AND` is `and`), so they cannot be variable names.

The Spanish connectives `y`/`e`, `o`/`u` and `no` are not aliases: `Y`, `O` and `NO` can be variable names, and a device still running an older version would not read an expression written with them. Where one can only be meant as the connective (between two complete conditions, `A1 == 1 y A2 == 2`, or `no` before a condition), the syntax error says so (`syntax_word`: "Write `and` instead of `y`") and the designer offers a button that puts the right word in its place.

Syntax errors carry a translatable form (`LogicSyntaxError.msg`: `syntax_word`, `syntax_end`, `syntax_unexpected`, `syntax_expected`, `syntax_unterminated`, `syntax_character`, `syntax_between`, `syntax_chained`, `syntax_in_empty`, `syntax_field`, `syntax_nesting`), which the analyzer passes on as its diagnostic's `msg`; the designer says them in the interface language with the bit of the expression where they are, and names value types in words ("a number", "a text"). Every expression field links to an in-app «Logic language guide» with the operators, values and functions, with examples.

An expression is at most 4,000 characters long, and brackets, function calls, `not` and signs nest at most 200 levels deep. Deeper nesting is a syntax error.

## Null semantics

- Any comparison involving an unanswered or DK/RF value is **false**. This includes `!=`, `in` and `between`.
- Arithmetic involving null returns null. Dividing by zero returns null.
- In a condition, null counts as false. `not null` is true.
- `Q == null` and `Q != null` test whether Q is unanswered. This is the only exception to the rules above; `answered(Q)` is the clearer form.
- An expression never throws. Anything it cannot compute becomes null.

## Scope

| Name                                                         | Meaning                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `Q5_AGE`                                                     | A question or computed variable defined **earlier** in the questionnaire |
| `case.region`                                                | Sample data of the case                                                  |
| `interviewer.firstName`, `respondent.firstName`, `project.x` | Context profiles                                                         |
| `mode`                                                       | `"CATI"`, `"CAPI"`, `"CAWI"` or `"PAPI"`                                 |
| `index`                                                      | Current roster row (1-based), available inside rosters                   |
| `HH[2].AGE`                                                  | A field of one roster row                                                |
| `HH.AGE`                                                     | A roster column, as an array                                             |
| `code`                                                       | Inside `optionFilter`: the option being tested                           |

## Functions

| Function                       | Result                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `answered(Q)`                  | Q has an answer (DK and RF count as answered)                                                                                |
| `count(Q, code)`               | How many elements of a multi-choice answer or roster column equal `code`                                                     |
| `sum(…)`, `min(…)`, `max(…)`   | Calculated over numeric arguments; arrays are flattened and unanswered values ignored. Null if there is nothing to calculate |
| `length(x)`                    | Length of a text, or the number of selected codes or rows                                                                    |
| `contains(Q, code)`            | The multi-choice answer includes `code`, or the text includes the substring                                                  |
| `matches(Q, pattern)`          | The text matches a regular expression (`^abc`, `\\d{3}-\\d{4}`, `(ceo                                                        | gerente)$`): anywhere in it unless anchored with `^`and`$`, case ignored. Runs in time proportional to the text whatever the pattern; back-references and look-around are not supported |
| `age(dob, ref?)`               | Completed years; `ref` defaults to today                                                                                     |
| `datediff(a, b, unit?)`        | `b − a` in `"days"` (default), `"weeks"`, `"months"`, `"years"`, `"hours"` or `"minutes"`                                    |
| `today()`                      | Today's date (ISO)                                                                                                           |
| `date(s)`                      | The ISO date, or null when invalid                                                                                           |
| `label(Q)`                     | Label of the selected code in the active language                                                                            |
| `isDK(Q)`, `isRefused(Q)`      | Q holds that special answer                                                                                                  |
| `rosterCount(R)`               | Number of rows in roster R                                                                                                   |
| `any(R, expr)`, `all(R, expr)` | `expr` evaluated in each row of R; `all` is true for an empty roster                                                         |
| `round(x, n?)`, `abs(x)`       | Arithmetic helpers                                                                                                           |

## Where logic attaches

| Rule                | Field                                                                                                 | Example                       |
| ------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------- |
| Display condition   | `showIf` (on any item, block, roster or section)                                                      | `Q2 in (1, 2)`                |
| Skip                | `skips: [{ when, to }]`. `to` is a later item id, `END_ROW` or `END`                                  | `Q5 < 18` → `SEC_D`           |
| Hard check          | `validations: [{ severity: "error", when, message }]`                                                 | `Q10 > Q9`                    |
| Soft check          | `validations: [{ severity: "warning", … }]`; the interviewer confirms, and the confirmation is logged | `Q5 > 95`                     |
| Computed variable   | `{ kind: "computed", formula }`                                                                       | `round(Q20 / (Q19/100)^2, 1)` |
| Option filter       | `optionFilter`                                                                                        | `code != Q3`                  |
| Roster count        | `count: { type: "expression", expr }`                                                                 | `Q4`                          |
| End interview       | `endIf: [{ when, disposition }]`                                                                      | `Q1 == 2` → `SCREENED_OUT`    |
| Quota               | `quotas: [{ when, max }]`                                                                             | `AGE_GROUP == 3`, max 150     |
| Assignment on entry | `prefill`                                                                                             | `case.region`                 |

A quota is checked when a question or computed variable it reads gets its value. A quota that only reads sample fields (`case.region == 2`) is checked when the interview starts, before the first question.

A question with `urlParam` takes its answer from the link (`?sede=2`) only when the value passes the question's own checks: an option code, the range, decimals, length, pattern, format (email, phone) and date limits. Otherwise the value is ignored and the question is asked.

## Piping

Pipes are written in question text, instructions, option labels, messages and scripts:

```
{{Q3_NAME}}  {{case.city}}  {{interviewer.firstName}}  {{respondent.firstName}}
{{today | date:"long"}}  {{Q7 | label}}  {{roster.HH_MEMBERS[i].NAME}}
{{#if Q2 == 1}}your husband{{else}}your wife{{/if}}
```

A pipe resolves at render time from the current answers, the case, the interviewer and the project. The `date` filter takes `"full"`, `"long"`, `"medium"` (default), `"short"` or `"iso"`; any other style blocks publishing. In preview, an unresolved pipe shows as `[Q3_NAME]`. If a pipe names an unknown variable, or a variable that is only asked later, publishing is blocked.

## Static analysis at publish

Publishing is blocked by any of these errors:

- Syntax errors
- Unknown variables or functions
- Wrong function arity
- Type mismatches
- Forward references
- Skips that go backwards, target an unknown item, or cross a roster boundary
- Unreachable items
- Cycles between computed variables
- Missing or malformed pipes, including pipes in shared answer set labels and unknown filter arguments
- Duplicate ids or variables, or reserved names (keywords in any case, `mode`, `index`, `code`, `i`, `today`, `roster` and the context names `case`, `interviewer`, `project`, `respondent`)
- Duplicate codes, or codes that clash with the special codes
- Comparing with a code that is not in the answer set (`A == 7`)
- Unknown answer sets, empty option lists and invalid ranges or patterns
- A text empty in the main language, or not translated into another of the questionnaire's languages: any text shown, the questionnaire's title, options, grid rows, checks' messages, answer sets and scripts included (a unit or a mode's own wording only once it has one)

These only produce warnings: an item hidden in every mode, and a computed type that differs from the declared one.
