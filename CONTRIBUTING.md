# Contributing to HexSettle

Thanks for wanting to help. This page says how changes get in. The technical
rules for the code itself are in [AGENTS.md](AGENTS.md); please read that too.

## Who decides

The maintainer reviews and merges every change, and decides what goes into the
game. A pull request that works may still be declined if it does not fit where
the project is going, so for anything beyond a small fix, ask first.

## Before you write code

- **Bug:** open an issue saying what you did, what happened and what you
  expected. A game code or screenshot helps. Small, obvious fixes can go
  straight to a pull request.
- **New feature, rule change or new option:** open an issue describing it and
  wait for a yes before building it. This saves you writing something that
  will not be merged.
- **Security problem:** do not open a public issue. See [SECURITY.md](SECURITY.md).

## Making a change

1. Fork the repository and create a branch from `main` with a short name, such
   as `fix-trade-timeout`.
2. Make the change, following [AGENTS.md](AGENTS.md).
3. Add or update tests. Rule changes need an engine test; room and lobby
   changes need a server test.
4. Run all three, and make sure they pass:

   ```bash
   npm test
   ```

   ```bash
   npm run typecheck
   ```

   ```bash
   npm run build
   ```

5. If you changed anything on screen, try it in a browser at a computer width
   and a phone width, and add a screenshot to the pull request.
6. Open a pull request against `main` and fill in the template.

## What makes a pull request easy to accept

- It does one thing. Unrelated tidying goes in its own pull request.
- It says what changed for a player, not only what changed in the code.
- It keeps saved games working (see "Saved games survive updates" in AGENTS.md).
- It adds no dependency that was not agreed in an issue.
- The automated checks pass.

Expect review comments; they are about the change, not about you. If a pull
request goes quiet for a few weeks it may be closed, and you are welcome to
reopen it when you pick it back up.

## Using coding agents

Changes written with the help of a coding agent are welcome on the same terms
as any other: you have read and understood the change, you ran the checks, and
you answer the review. Point the agent at AGENTS.md.

## License of contributions

HexSettle is under the GNU Affero General Public License, version 3 or later.
By opening a pull request you agree that your contribution is yours to give
and is offered under that same license.

## Conduct

Be civil and assume good faith. Harassment and personal attacks are not
welcome in issues, pull requests or anywhere else in the project, and the
maintainer may remove comments or block accounts that ignore this.
