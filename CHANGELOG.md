# Changelog

Changes people using the packages will notice. Versions before this file are listed under
[Releases](https://github.com/gAI-ventures/pilotfish-ai/releases).

## Unreleased

## @gaiventures/pilotfish-mcp 0.1.180

- `pilotfish-mcp` now reports unknown options and invalid port numbers in one line on stderr and exits with code 2.

## @gaiventures/pilotfish-mcp 0.1.179

- pilotfish is now developed in this repository, and pull requests are merged here.
- A page can no longer hold up the browser tools for seconds with a very long class name, field value, address or number.
- A wait that ends as the page moves to another one shows that page once it has drawn. It could show an empty page, and say
  a loading line had finished or a text was gone when the new page had only not drawn yet.
- A checkbox, radio or switch that a page draws itself can be ticked on a short form or page. The whole form or page was
  taken for the checkbox, and clicking it did nothing.
- After a code, a sign-in or a bot check, the agent goes on from the page that follows once it has drawn. It could go on
  from an empty page still on its way, and take a refused code for an accepted one.
- Filling a form reads a checkbox, radio or switch that a page draws itself from its real input. A box it had just ticked
  was reported as unchecked and the form was not sent, and one already ticked could be unticked.
- The package page has a recorded run, pictures of how a step works, and links to the docs.

## @gaiventures/pilotfish-mcp-managed 0.1.77

- The package page shows the app and links to the docs, pricing and security pages.

## @gaiventures/pilotfish 0.1.38

- The package page lists the webhook events and task sources of errands and connectors.
- `enabled` on a connector is described as it works: it is on once every one of its tools passed a test as your account.

## pilotfish-ai 0.1.9 (Python)

- The package page lists the webhook events and task sources of errands and connectors.
