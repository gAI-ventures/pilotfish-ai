# Token scoreboard

An agent pays for every character a browser tool returns. This is what each page in [the reef](../reef/README.md) costs
from opening it to finishing its steps, measured on every pull request in a real Chrome with no model involved.

<!-- scoreboard -->
| Page | Calls | Characters | Tokens, about |
| --- | ---: | ---: | ---: |
| [below-the-fold](../reef/below-the-fold/) | 3 | 1,007 | 252 |
| [div-button](../reef/div-button/) | 3 | 620 | 155 |
| [frame-form](../reef/frame-form/) | 5 | 1,225 | 306 |
| [late-rerender](../reef/late-rerender/) | 3 | 730 | 183 |
| [shadow-checkout](../reef/shadow-checkout/) | 3 | 695 | 174 |
| [styled-checkbox](../reef/styled-checkbox/) | 7 | 1,849 | 462 |
| **All** | **24** | **6,126** | **1,532** |
<!-- /scoreboard -->

Tokens are characters divided by four, a rough guide: the real count depends on the model.

- A pull request that makes a page dearer by more than 2% plus 200 characters (about 50 tokens), or adds a call, fails until the new number is accepted on purpose.
- Made one cheaper? Run `npm run reef:update` and commit the result.

These are small test pages, made to compare pilotfish with itself over time. For comparisons with other tools on real
sites, see [benchmarks/](../benchmarks/).
