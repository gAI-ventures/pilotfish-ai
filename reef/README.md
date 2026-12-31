# Hard pages

Every folder here is one small web page that once beat a browser agent, or could. pilotfish has to get through all of
them, in a real Chrome, on every pull request.

**Found a page pilotfish cannot handle?** Send it, and it stays here as a test with your name on it.

## Add a page

1. Copy the difficult part of the page into `reef/<short-name>/page.html`. Strip it down to what makes it hard, use
   made-up names and text, and keep it self-contained: no network, no real site's name, logo or data.
2. Add `reef/<short-name>/case.json`:

   ```json
   {
     "title": "The button lives in a shadow root",
     "by": "your-github-login",
     "why": "One sentence on what makes it hard.",
     "steps": [{ "click": "Add to basket" }],
     "expect": "Basket: 1 item"
   }
   ```

   A step is `{ "click": "<visible name>" }` or `{ "type": "<field label>", "text": "<what to type>" }`. `expect` is text
   the page shows only when every step worked.
3. Run `npm run reef`. If it fails, that is what we are after: open the pull request as it is, and say that it fails.
   You do not have to fix it. If you can, even better.

No time for a pull request? [Open an issue](https://github.com/gAI-ventures/pilotfish-ai/issues/new?template=break-the-fish.yml).

What each page costs in calls and tokens: [the scoreboard](../docs/SCOREBOARD.md). Everyone who sent one: [CONTRIBUTORS.md](../CONTRIBUTORS.md).
