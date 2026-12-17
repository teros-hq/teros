# Requests

The app with which every agent asks the person for what it needs to go on
(`docs/specs/core/requests.md`). It is a thin client: each tool calls an action
of the backend (`requests/<action>`), which keeps the requests, draws the cards
and does what the person accepts. The app holds no data and cannot answer for a
person.

| Tool | What it does |
|------|--------------|
| `request-app` | Asks for an app. The person installs it, connects it or gives access from one card, and the agent is told when it can use it |
| `decision-propose` | Asks the person to decide, with a card |
| `decision-respond` | Ends what the person said about a decision in their own words |
| `decision-take` | Records a decision the agent takes on its own topic |
| `decision-list`, `decision-read` | Read the decisions of the workspace |
