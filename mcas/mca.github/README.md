# GitHub MCA

Integrate GitHub repositories, issues, pull requests, actions, and more into Teros.

## Features

- **Repository Management**: List, get, and create repositories
- **Issues**: Create, update, list, and comment on issues
- **Pull Requests**: Create, merge, and manage pull requests, including PR review
- **Local git workflow**: Clone a repository and work with the local git tools
- **Branches**: Create and manage branches
- **Commits**: View commit history and details
- **GitHub Actions**: List workflows, view runs, and trigger workflows
- **File Operations**: Read and write files in repositories
- **Search**: Search repositories and code across GitHub

## Setup

GitHub works through a GitHub App, which Teros cannot set up from the UI yet.

### 1. Create the GitHub App

1. Open GitHub > Settings > Developer settings > GitHub Apps > New GitHub App
   (https://github.com/settings/apps/new)
2. Set the **Callback URL** to `<your-backend>/auth/mca/callback`
3. Set the **Webhook URL** to `<your-backend>/webhooks/github` (it must be reachable from the
   internet; otherwise leave webhooks off)
4. Under **Permissions**, set Contents, Issues, Pull requests, Actions, Administration and
   Workflows to read and write, and Metadata to read
5. Generate a client secret and a private key

### 2. Configure the system secrets

On the server, write `.secrets/mcas/mca.github/credentials.json` in the Teros folder:

```json
{
  "GITHUB_APP_ID": "...",
  "GITHUB_APP_CLIENT_ID": "...",
  "GITHUB_APP_CLIENT_SECRET": "...",
  "GITHUB_APP_PRIVATE_KEY": "-----BEGIN RSA PRIVATE KEY-----\n...",
  "GITHUB_APP_WEBHOOK_SECRET": "...",
  "GITHUB_APP_SLUG": "..."
}
```

Then restart Teros, open the GitHub app in Teros and click **Connect**.

Each person's user tokens (`USER_ACCESS_TOKEN`, `USER_REFRESH_TOKEN`,
`USER_TOKEN_EXPIRES_AT`, `USER_LOGIN`) are stored by the app's OAuth flow.

## Usage Examples

### List Repositories

```javascript
// List your repositories
list-repos({ owner: "your-username" })

// List organization repositories
list-repos({ owner: "your-org", type: "all" })
```

### Create an Issue

```javascript
create-issue({
  owner: "your-username",
  repo: "your-repo",
  title: "Bug: Something is broken",
  body: "Detailed description of the issue...",
  labels: ["bug", "high-priority"]
})
```

### Create a Pull Request

```javascript
create-pull({
  owner: "your-username",
  repo: "your-repo",
  title: "feat: Add new feature",
  body: "This PR adds...",
  head: "feature-branch",
  base: "main"
})
```

### Trigger a Workflow

```javascript
trigger-workflow({
  owner: "your-username",
  repo: "your-repo",
  workflow_id: "deploy.yml",
  ref: "main",
  inputs: {
    environment: "production"
  }
})
```

### Search Code

```javascript
search-code({
  query: "addClass in:file language:js repo:jquery/jquery"
})
```

## Available Tools

### Repository Management
- `list-repos` - List repositories for a user or organization
- `get-repo` - Get detailed information about a repository
- `create-repo` - Create a new repository

### Issues
- `list-issues` - List issues with filters
- `get-issue` - Get issue details
- `create-issue` - Create a new issue
- `update-issue` - Update an existing issue
- `add-issue-comment` - Add a comment to an issue
- `add-labels-to-issue` - Add labels to an issue
- `search-issues` - Search issues

### Pull Requests
- `list-pulls` - List pull requests
- `get-pull` - Get pull request details
- `create-pull` - Create a new pull request
- `merge-pull` - Merge a pull request
- `list-pr-files` - List the files changed in a pull request
- `list-pr-commits` - List the commits in a pull request
- `list-pr-review-comments` - List the review comments on a pull request
- `request-reviewers` - Request reviewers for a pull request
- `create-pr-review` - Create a pull request review

### Branches
- `list-branches` - List branches in a repository
- `get-branch` - Get branch information
- `create-branch` - Create a new branch

### Commits
- `list-commits` - List commits in a repository
- `get-commit` - Get commit details
- `compare-commits` - Compare two commits or branches

### GitHub Actions
- `list-workflows` - List workflows in a repository
- `list-workflow-runs` - List workflow runs
- `get-workflow-run` - Get a workflow run
- `list-workflow-run-jobs` - List the jobs of a workflow run
- `trigger-workflow` - Trigger a workflow dispatch event
- `rerun-workflow-run` - Re-run a workflow run
- `cancel-workflow-run` - Cancel a workflow run

### Releases
- `list-releases` - List releases
- `create-release` - Create a release

### File Operations
- `get-file-content` - Get file content from a repository
- `create-or-update-file` - Create or update a file

### Search
- `search-repos` - Search for repositories
- `search-code` - Search for code across GitHub

### Account
- `get-installation-context` - Get the App installation context
- `get-user` - Get user information
- `get-rate-limit` - Get the current rate limit
- `dispatch-event` - Send a repository dispatch event

### Local git and clone
- `clone-repo` - Clone a repository into the agent workspace
- `-cleanup-agent-clones` - Clean up agent clones
- `git-status` - Show the working tree status
- `git-add` - Stage changes
- `git-commit` - Commit staged changes
- `git-push` - Push commits
- `git-checkout` - Switch branches or restore files
- `git-rm` - Remove files
- `git-mv` - Move or rename files
- `git-read-file` - Read a file from the clone
- `git-write-file` - Write a file in the clone
- `git-list-files` - List files in the clone
- `git-pull` - Pull changes
- `git-diff` - Show changes
- `git-log` - Show commit history
- `git-batch-commit` - Commit several changes at once
- `git-stash` - Stash changes
- `git-merge` - Merge branches
- `git-rebase` - Rebase branches
- `git-reset` - Reset the working tree
- `git-cherry-pick` - Cherry-pick a commit
- `git-config` - Read or write git config
- `git-tag` - Manage tags
- `git-remote` - Manage remotes
- `git-blame` - Show line authorship
- `git-bisect` - Bisect commits
- `git-fetch` - Fetch from the remote
- `git-cleanup` - Clean up the clone

### Health
- `-health-check` - Verify the GitHub App and connectivity

## Security Notes

- Agents act with the GitHub App installation and each person's user-to-server token, not with a
  personal access token
- User tokens are stored encrypted by Teros, never logged
- The App installation should cover only the repositories you want agents to reach
- **Path-segment validation**: every agent-supplied identifier interpolated into an API path (`owner`, `repo`, `org`, `workflow_id`, create-repo `name`) is validated at the handler boundary against `GITHUB_SEGMENT_RE` (`^[A-Za-z0-9][A-Za-z0-9._-]*$` — same charset as clone-repo), and `githubRequest` centrally rejects any request path containing `.`/`..` segments, `//`, `?`, `#`, whitespace, control characters or backslashes before resolving any token. Invalid input throws `GitHubInvalidInputError` (`[GITHUB_INVALID_INPUT]`, status 400) and never reaches the network. Query values belong in `options.params` — never in the path.

## Troubleshooting

### "Bad credentials" error
- Reconnect your GitHub account in Teros
- Check that the App installation covers the repository

### "Not Found" error
- Verify the repository owner and name are correct
- Check that the App installation covers the repository (especially for private repos)

### Rate Limiting
- GitHub App installation tokens have their own rate limits
- The MCA returns rate limit information in error messages; `get-rate-limit` shows the current one

## Links

- [GitHub REST API Documentation](https://docs.github.com/en/rest)
- [GitHub Apps Documentation](https://docs.github.com/en/apps)
- [GitHub API Rate Limits](https://docs.github.com/en/rest/overview/resources-in-the-rest-api#rate-limiting)
