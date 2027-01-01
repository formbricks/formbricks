---
status: proposed
---

# Routes move to the API server by group behind a switch, and single-process stays the default

The move happens on `main`, one route group at a time. Two optional settings, read once at start-up, choose what runs: a server mode (`single` or `split`) and the list of groups the API server answers. With the mode at `single` the container runs exactly today's code path, and that stays the shipped default until the compatibility suite and the load test pass. We chose this over one large switch-over because a mistake in shared plumbing then shows up on the group whose only caller ships in the same image, and an operator who hits a problem can go back with a restart.

The groups move in this order: `/api/internal`, `/api/v3`, v1/v2 management, storage, v1/v2 client, then authentication with OAuth, MCP and the gateway hooks.

## Considered Options

- **A long-lived branch merged after the load test**: rejected. It drifts from `main` for months and puts all the risk in one merge.
- **One switch per route**: rejected. About 390 switches cannot be managed, and the compatibility suite is organized by group.
- **A switch that can change while the server runs**: rejected. Both processes would have to agree in the middle of a request, for no gain over a restart.

## Consequences

- While a group exists in both places, the Next.js route file and the API server mount the same handler module. There is no copy that can drift.
- A group moves only when its compatibility checks exist and pass against the Docker image.
- Each group's switch and its old route files are removed one minor release after the default becomes `split`; the mode setting one release after that. The release numbers are written on each switch when it is created.
- The social-preview image route stays in Next.js, because it uses the framework's image renderer.
- Pages keep reading the database in this project. Moving them to API calls is a follow-up.
