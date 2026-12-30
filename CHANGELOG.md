# Changelog

Changes people using the packages will notice. Versions before this file are listed under
[Releases](https://github.com/gAI-ventures/pilotfish-ai/releases).

## Unreleased

- pilotfish is now developed in this repository, and pull requests are merged here.
- A page can no longer hold up the browser tools for seconds with a very long class name, field value, address or number.
- A checkbox, radio or switch that a page draws itself can be ticked on a short form or page. The whole form or page was
  taken for the checkbox, and clicking it did nothing.
- After a code, a sign-in or a bot check, the agent goes on from the page that follows once it has drawn. It could go on
  from an empty page still on its way, and take a refused code for an accepted one.
- Filling a form reads a checkbox, radio or switch that a page draws itself from its real input. A box it had just ticked
  was reported as unchecked and the form was not sent, and one already ticked could be unticked.
