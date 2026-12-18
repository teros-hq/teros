/**
 * Teros platform guide — agent-oriented distillation.
 *
 * This is the SOURCE the agent consumes to instruct the user on how to use
 * Teros. It is NOT the human-facing prose of `docs/context/USER_GUIDE.md`
 * ("click here…"); it is rewritten as "for need X → use window/action Y" so the
 * agent can translate it into natural language for the user, in the user's own
 * language.
 *
 * Kept in TypeScript (not a loose .md) on purpose: type-safe, testable, and
 * robust inside the MCA container (no runtime file IO / path resolution). The
 * content is versioned in git and reviewed in PR. If we ever need to edit it
 * without a redeploy, Phase 2 moves it to DB/volume (see TER-583).
 *
 * Editing rules:
 *  - `id` is a STABLE kebab-case key. It is the enum value `get-guide-section`
 *    accepts. Renaming an id is a breaking change for the tool surface.
 *  - `summary` is one line for the index (`list-guide-topics`); keep it short.
 *  - `body` is agent-oriented markdown. Use the REAL window/action names the
 *    user sees in the UI (Create Agent, Providers, Catalog, Board…).
 *  - This file is the source of truth. `docs/context/USER_GUIDE.md` is derived
 *    from it. When the platform changes, update this file first, then that one.
 *  - Describe the Advanced interface. Where the cloud and your own install
 *    differ, say both ("in the cloud… / on your own install…").
 */

export interface GuideTopic {
  /** Stable kebab-case id. The enum value `get-guide-section` accepts. */
  id: string;
  /** Short human title. */
  title: string;
  /** One-line description for the index (`list-guide-topics`). */
  summary: string;
  /** Synonyms/keywords to help the agent pick the right topic (hint only, no embeddings). */
  keywords: string[];
  /** Agent-oriented markdown: "for need X → use window/action Y", real UI names. */
  body: string;
  /** Related topic ids to suggest as follow-ups. */
  related?: string[];
}

export const GUIDE_TOPICS: GuideTopic[] = [
  {
    id: 'overview',
    title: 'What Teros is',
    summary: 'What Teros is, its two editions (cloud and your own install), and the core concepts (agent, workspace, conversation, task, app, provider, skill).',
    keywords: ['what is teros', 'overview', 'concepts', 'glossary', 'terms', 'mca', 'app', 'definitions', 'edition', 'cloud', 'self-hosted', 'community', 'open source', 'license', 'agpl'],
    body: `# What Teros is

Teros is a platform where the user creates **personalized AI assistants (agents)** that can act, not just answer. Unlike a plain chatbot, a Teros agent can connect to the user's apps (Gmail, Calendar, GitHub, Notion, Linear, Jira and many more), work through tasks on its own, remember things and wake itself up, and collaborate with other people inside a shared workspace.

## Two editions
- **Cloud** — Teros hosted at **https://os.teros.ai**.
- **Your own install (community edition)** — the same Teros running on the user's own server. There an **administrator** of the instance sets up the AI providers and the apps for everyone.

Teros is **open source** under the AGPL-3.0 license (**About Teros** in the account menu shows the license and legal notices). Where something differs between the editions, the other topics say "in the cloud…" or "on your own install…".

## Core concepts (use these exact terms when explaining)
- **Agent** — an AI assistant with a personality, an AI model, apps and skills. The user's main unit of work. A default agent named **Iria Devon** is created at sign-up.
- **Workspace** — a space with its own files, agents, apps, members and tasks. **Everything in Teros is scoped to a workspace**; switching workspace changes which conversations, agents, apps and tasks are visible. Each user gets a **private workspace** at sign-up that cannot be deleted or archived.
- **Conversation / Chat** — a conversation between the user and an agent. A conversation starts **personal** (only its creator sees it) and can be made **shared** with the workspace.
- **Task** — a piece of work in the workspace's **task tree**. A **project** is a kind of task that groups others. Tasks can be assigned to an agent, which works them on its own (autoplay).
- **MCA / App** — the same thing. An "MCA" is the technical plugin that exposes **tools**; in the UI it is called an "app". It can be an external integration (Gmail, GitHub…) or a Teros capability (Terminal, Filesystem, Memory…).
- **Tool** — one concrete action an agent can run (read an email, create an issue, list files). Each app exposes several tools.
- **Provider** — an AI model credential (Anthropic, OpenAI, Gemini…). It is what makes the agent "think".
- **Skill** — a reusable block of instructions assignable to several agents.
- **Waiting for you** — the one place where everything that needs the user (permissions, decisions, forms, sign-ins, reviews) waits for them.`,
    related: ['getting-started', 'agents', 'apps-and-providers'],
  },
  {
    id: 'getting-started',
    title: 'Getting started',
    summary: 'How to access and sign up, email verification, the waitlist when it is on, the welcome steps, password recovery, and getting a first reply from the agent.',
    keywords: ['access', 'sign up', 'signup', 'register', 'login', 'waitlist', 'onboarding', 'first steps', 'private beta', 'google login', 'github login', 'microsoft login', 'forgot password', 'reset password', 'verification code', 'welcome'],
    body: `# Getting started

## Access & sign up
- **Cloud:** open **https://os.teros.ai** in a modern browser. **Own install:** open the address the administrator gave. Teros is a PWA, so it can be installed as a standalone app from the browser menu.
- Sign up needs **email**, **password (min. 8 characters)** and a **display name**. Teros then emails a **6-digit code** ("Check your email") to verify the address. On your own install this step exists only when the instance has email configured.
- The sign-in screen shows only the methods the instance has configured: email and password, and when set up, **Continue with Google**, **GitHub** or **Microsoft**.
- After **5 failed logins** the account is locked for 15 minutes.
- At sign-up the user gets a welcome email, a default agent **Iria Devon**, and a **private workspace** (cannot be deleted or archived).

## Waitlist (only when it is on)
In the cloud, new accounts normally get in straight away. Only if the cloud turns the waitlist on do new accounts land on a **"Private Beta"** screen until access is granted; an email arrives when approved, and **reloading the page** enters the app. The message "Platform access not granted" means the account is still waiting. On your own install there is no waitlist.

## Forgot your password
On the sign-in screen, **"Forgot your password?"** emails a **6-digit code**; the user types it and chooses a new password. It also works for accounts created with Google, GitHub or Microsoft, which can then sign in with a password too. A few codes per hour at most.

## Welcome steps
On first entry a short guided start runs: **accept the terms** → **welcome** → (own install, administrator only: **connect a model**, tested with a real reply) → **about you** (use case and a preferred name, max 40 characters) → **done**.

## First message
The agent needs a provider (an AI model) to reply.
- **Cloud:** the hosted **Teros** provider needs no key of the user's own; other providers can be added in **Providers**.
- **Own install:** an administrator connects providers for everyone (Providers window or the welcome step).

Then click **+ New chat** in the navbar and send a message. The user can also just ask Iria: *"help me set up Teros"* — she guides the setup.`,
    related: ['apps-and-providers', 'interface', 'chat-and-voice', 'profile'],
  },
  {
    id: 'interface',
    title: 'The interface',
    summary: 'How the app is organized: the navbar on the left, windows in a tiling layout, the Launcher, and the windows you can open.',
    keywords: ['interface', 'layout', 'windows', 'tiling', 'sidebar', 'navbar', 'navigation', 'panels', 'desktop', 'launcher', 'pin', 'tabs', 'conversations'],
    body: `# The interface

## Windows, not pages
Teros works like a **desktop with windows** you can split, drag and arrange (think VS Code panels), not separate web pages. Opening something **adds a window** in a tab; it doesn't replace what you had, so a chat, the Tasks window and a file can be open at once. Windows can be split side by side, and there are several **desktops**. Your layout is **saved per workspace** and restored when you come back. On mobile everything collapses into tabs.

## The navbar (left)
One bar on the left, from top to bottom:
- **+ New chat** — starts a chat with the workspace's main agent.
- The **workspace selector** — switch workspace, or create one with its "+".
- **Waiting for you** — with an amber count when something needs the user (see the chat topic).
- The **workspace zone** — pinned windows shared by the workspace (owners and admins edit it).
- **Just for you** — the user's own pins and recent conversations.
- The **account menu** at the bottom: Profile, Providers, What's new, About Teros, the light/dark toggle, and admin windows for admins.

Pin a window by dragging its tab onto the navbar; a pin's "···" menu renames or moves it. The navbar can be collapsed, resized, or hidden with **⌘B / Ctrl+B**.

## Opening windows: the Launcher
The **"+" in the tab strip** (or an empty area) opens the **Launcher** ("New tab"): every window grouped in sections (Start, Work, Apps, Account, Tools…) with a search box.

## Windows you can open (point the user to the right one)
**Home**, **Chat**, **Conversations** (all chats: Active / Inactive / Archived / All, filter by agent, search by content), **Tasks**, **Agents**, **Agent** (agent editor), **Create Agent**, **My Apps**, **App** (one app), **Catalog**, **Providers**, **Profile**, **Skills**, **Automate**, **Workspaces** / **Workspace**, **Waiting for you**, **File Browser**, **File Viewer** (live HTML), **Markdown Viewer**, **Code Editor**, **Terminal**, **Browser**.

> Admin-only windows (Users, Agent Apps, Console, Model Health, Monitoring…; on your own install also **Setup**) need an admin role. If a regular user asks for them, explain that.`,
    related: ['chat-and-voice', 'agents', 'files'],
  },
  {
    id: 'chat-and-voice',
    title: 'Chatting, permissions & Waiting for you',
    summary: 'Starting a chat, what you can send, voice notes, the permission card, Waiting for you, decisions, inline forms, stopping the agent, and personal vs shared chats.',
    keywords: ['chat', 'message', 'voice', 'voice note', 'permissions', 'allow', 'deny', 'tool call', 'stop', 'interrupt', 'queue', 'attachments', 'microphone', 'search', 'form', 'forms', 'inline form', 'structured input', 'fill a form', 'request-user-input', 'waiting for you', 'te esperan', 'pending approvals', 'decision', 'decisions', 'hold to confirm', 'personal', 'shared', 'private chat'],
    body: `# Chatting, permissions & Waiting for you

## Start a chat & what to send
Click **+ New chat** in the navbar: a chat opens with the workspace's main agent (to talk to another agent, open it from **Agents** or the agent editor). The user can send **text** (Markdown), **files** (attach, drag and drop, or paste images; PDFs become text, audio is transcribed, images go to models that can see them) and **voice notes**. If a message fails to send, a **Retry** button appears on it.

## Voice notes
The microphone in the composer records a **voice note**: record, pause, play back, discard. Then send the audio, or **transcribe** it to editable text first.

## The permission card (the key safety control)
When an agent wants to run a tool that needs approval, the **tool card itself** asks: the app, what the action does, badges (**Reads only**, **Irreversible**, **Network**), its key parameters, and **View JSON** for all of them. Four buttons: **Always deny · Deny · Always allow · Allow** ("Always" asks for confirmation and also answers the same tool's other pending requests in open conversations). Actions that **send something outside or cannot be undone** are approved by **pressing and holding** the button. The request waits for the user's decision; there is no timeout.

When several tools wait together, each keeps its own card inside one frame: **"N actions need your approval"**, with **Deny all** and **Allow reversible** (held actions are never included in "allow all").

## Waiting for you (Te esperan)
One window per workspace collects **everything that needs the user**: permissions, decisions, forms, sign-ins, questions, reviews, their own tasks and terminals. Tabs: **Pending**, **Decided**, **Who decides**. The navbar shows the count, and a line above a chat's composer says what that chat is waiting for. Tasks that run on their own also wait here when they need a permission.

## Decisions
An agent can **propose a decision** with options instead of picking silently. The user answers on a **decision card** (in the chat and in Waiting for you), can pick **something else**, and can **undo**. Teros records who decided, and agents work under the decisions in force.

## Inline forms
When an agent needs several values at once (dates, choices, amounts, short texts), it sends a **form in the chat**: typed fields, an always-present **Notes** field, and **Send**. The conversation waits until the user submits or taps **"I'd rather answer in the chat"**. After sending, the card becomes a read-only summary. Forms survive reloads.

> For you, the agent: send one with the **request-user-input** tool (a Notes field is appended automatically — never add your own). Read the \`notes\` in the result: it may qualify or correct the answers.

## Stopping & queued messages
While the agent works, a **stop** button shows: a tap stops softly; press and hold (or Shift+click) stops at once (it warns if an irreversible tool is mid-run). New messages sent meanwhile are **queued** and processed in order. Drafts are saved per chat.

## Personal and shared chats
A new chat is **personal**: only its creator sees it (lock icon). **Make shared** in the chat's **⋮** menu shares it with the workspace (Teros first checks for personal apps in it); **Make personal** undoes it.

## Chat menu (⋮) & search
Rename, View token usage, **Move to workspace**, Make shared / Make personal, Archive. The header shows the agent's model; click it to change it. New chats are **auto-named** from the first messages. The **Conversations** window searches the content of all chats.`,
    related: ['agents', 'apps-and-providers', 'files'],
  },
  {
    id: 'agents',
    title: 'Agents',
    summary: 'Creating an agent from a role template and editing it: name, context (system prompt), apps and system capabilities, skills, model, Claude Code runner.',
    keywords: ['agent', 'create agent', 'edit agent', 'template', 'role', 'context', 'system prompt', 'persona', 'iria', 'capabilities', 'system capabilities', 'model', 'claude code runner'],
    body: `# Agents

## Create an agent
Open **Create Agent** (or the **Agents** window). It shows **12 role templates**: Personal Assistant, Product Manager, Fullstack Developer, DevOps Engineer, QA Tester, Automation Specialist, Data Analyst, UX Designer, Technical Writer, Security Analyst, Marketing Specialist, Customer Support. Picking one **creates the agent at once** with a random name and avatar, and opens its editor so the user can rename and adjust it.

> The user does not have to start from scratch — **Iria Devon** already exists from sign-up.

## Edit an agent
Open the **Agent** window (agent editor). Tabs:
- **Conversations** — chats with this agent; start a chat from here.
- **General** — name, full name, role, intro, **max steps** (default 20; **0 = unlimited**). Change the avatar by clicking the agent image in the header (JPEG/PNG/GIF/WebP up to 5 MB); color and icon via "Customize Appearance".
- **Context** — the agent's own **system prompt**: instructions it always follows. Put permanent instructions here instead of repeating them in each chat.
- **Apps** — the apps this agent may use: **Add App** to give one, ✕ to take it away. Below, **System capabilities**: **Terminal**, **Filesystem**, **Browser** and **UI** are **off by default** and switched on here, per agent. Also here: **"Work tasks with Claude Code"** (the Claude Code runner), which needs an Anthropic or MiniMax provider with an API key pinned on the agent.
- **Skills** — which reusable instruction blocks it has.
- **Model** — provider and model, with search, data-retention badges, and retired models greyed out. Leave it on **System Default** to follow the provider's default.

### Model policy (how the default works)
The **default model configured on a provider is the source of truth**. Resolution order: an explicit per-agent pin → the provider's default model → the system fallback. An agent with no specific reason to differ stays on **System Default** — do not pin a model just because another agent suggests it. Changing an agent's model is a considered decision: the \`set-agent-model\` tool takes a \`reason\` for the audit log.

The agent can be deleted from the same editor (with confirmation).

## Good practice to suggest
Create one agent per context (work, code, personal). If an agent gets stuck, try another model in the **Model** tab.`,
    related: ['apps-and-providers', 'skills', 'chat-and-voice'],
  },
  {
    id: 'apps-and-providers',
    title: 'Apps & providers',
    summary: 'Installing apps from the Catalog, connecting accounts, giving an agent access, per-tool permissions, app instructions, and adding AI providers.',
    keywords: ['app', 'apps', 'mca', 'catalog', 'install', 'connect', 'oauth', 'api key', 'grant access', 'tool permission', 'provider', 'llm', 'model', 'anthropic', 'openai', 'gmail', 'jira', 'atlassian', 'requires setup', 'instructions'],
    body: `# Apps & providers

## Install an app
Open the **Catalog** to browse everything connectable (Gmail, Calendar, Drive, GitHub, Notion, Linear, the **Atlassian** apps Jira, Confluence and Bitbucket, Perplexity, Web Fetch and many more); search and filter by category. Open an app and click **Install**; **Add another** installs a second instance (e.g. two Gmail accounts) under another name. Installed apps are listed in **My Apps**.

## Connect the account
- **OAuth** (Gmail, GitHub, Notion, Slack, Drive, Calendar…) opens the provider's sign-in.
- **API key** asks for a key.

App states: **Ready**, **Requires connection** (the user signs in), **Requires setup** (an administrator must set the app up first, in the **Agent Apps** window — the user cannot do it alone), **Session expired** (reconnect), **Error**. On your own install, an app the administrator has not set up cannot be installed and is hidden from members.

## Give an agent access (installing is not enough)
Installing does **not** let an agent use the app. Either the agent editor → **Apps** → **Add App**, or the App window → **Agents** tab. ("You don't have access to app X" means this step is missing.) Terminal, Filesystem, Browser and UI are not in the Catalog: they are **system capabilities** switched on per agent (see agents).

## The App window
Tabs **Overview**, **Linked apps**, **Permissions**, **Agents**, **Settings**. Settings holds the app's **Instructions** — text that reaches every agent using the app — and whether the app is **personal** or **shared** with the workspace. Disconnect, reconnect, rename or uninstall from here too.

## Per-tool permissions
In **Permissions**, each tool is **Auto** (runs), **Confirm** (asks the user) or **Block**. They apply to the **app**, so to every agent using it. **Apply to all** sets every tool at once, and a **default permission** covers tools not configured yet. Tools marked **read only** never ask.

## Providers (the AI models)
Open **Providers** (account menu). Types: Anthropic, OpenAI, Google Gemini, OpenRouter, Zhipu AI, Zhipu AI Coding, Ollama Cloud, MiniMax, Cloudflare Workers AI, Fireworks AI, Together AI, Helmcode, NaN Builders, Custom OpenAI-compatible (endpoint URL), plus **Teros** (hosted, cloud only, sizes L / M / S) and **Ollama Local** (own install only).

To add one: **+ Add Provider** → type → key or URL → **Add Provider**; the connection is **tested** on adding (a Test button re-checks and finds models). Green **Active** = ready; red **Error** = key invalid or expired. Each provider has a **default model**; one provider can be the default for new agents, and each agent can pin its own in its **Model** tab. On your own install, **only administrators** add or change providers (everyone else sees them read-only), and a provider that fails the test is not saved.

> When an agent drives a web browser with **Browserbase**, a live view window opens so the user can watch.`,
    related: ['agents', 'chat-and-voice', 'roles-and-troubleshooting', 'terminal-claude-code'],
  },
  {
    id: 'boards-and-autorun',
    title: 'Tasks & autoplay',
    summary: 'The task tree and the Tasks window (projects, board, today), task states, dependencies, reviewers, and autoplay (agents working their tasks on their own).',
    keywords: ['task', 'tasks', 'board', 'kanban', 'project', 'projects', 'today', 'tree', 'column', 'state', 'dependency', 'autorun', 'autoplay', 'slots', 'runner', 'autonomous', 'auto-wakes', 'review', 'reviewer', 'planned'],
    body: `# Tasks & autoplay

## One task tree
All work in a workspace lives in one **task tree**. A **project** is a task that groups others; tasks can have subtasks. Open the **Tasks** window; its views are **For you**, **Today**, **Projects**, **Tree**, **Summary** and **Board** (a kanban of the states below).

## Task states
**Planning → Pending → In progress → Blocked → In review → Done** (plus **Cancelled**). Finished tasks archive themselves after 15 days.

## A task
Title, description (Markdown), **assignee** (a person or an agent), **reviewer** (a person or an agent), **planned day**, **tags** (filter and search), dependencies, progress, input/output and a log. A project can carry a **context**: instructions for all its tasks. The user can ask an agent to create many tasks at once.

## Dependencies
A task can depend on others. It waits until each of them is **done or cancelled**. Teros prevents circular dependencies.

## Autoplay (agents working on their own)
1. In the **Today** view, open the **Autoplay** panel and add agents as **runners**.
2. Give each runner **slots** (how many tasks at once). Autoplay has a global play/pause, and each runner can be switched off.
3. Teros starts an agent's task when it is **Pending**, **assigned to that agent**, and **planned for today or earlier**. Tasks with no planned day are left alone unless the runner is set to also pick them up. Tasks start in queue order, within the slots.
4. The agent works the task in a **linked conversation** the user can open, adds progress, and moves it to **In review**.
5. The reviewer checks it: an agent reviewer works in its own review conversation; a person moves it to **Done**.

Only **autoplay** starts an agent's task: there is no Start button, and a task moved to In progress by hand goes back to the queue, first in that agent's autoplay. To get another agent to do something, create a task assigned to that agent. Agents do not start or hand work to each other any other way. When a task run needs a tool set to Confirm, it **waits in Waiting for you** instead of failing.

> Safety limit: **5 automatic wake-ups per task**. If an agent loops, Teros blocks the task with "Stopped after 5 automatic wake-ups without finishing. Reply to continue."

## The Tasks app (for agents)
Agents work tasks with the **Tasks** app: create and update tasks, dependencies, autoplay (slots, stop a running task), project status, and subscribing to task events.`,
    related: ['agents', 'workspaces', 'reminders'],
  },
  {
    id: 'workspaces',
    title: 'Workspaces',
    summary: 'What a workspace is, private vs shared, creating one, inviting members with roles, personal vs shared chats and apps, and switching workspaces.',
    keywords: ['workspace', 'collaboration', 'members', 'invite', 'invitation', 'roles', 'owner', 'admin', 'shared', 'private', 'personal', 'switch'],
    body: `# Workspaces

A **workspace** is a space with its own files, agents, apps, tasks and members. **Everything in Teros is scoped to a workspace** — switching workspace changes which conversations, agents, apps and tasks are visible.

## Types
- **Private** — created at sign-up, only the user has access. **Cannot be deleted or archived** (the permanent "home").
- **Shared** — the user creates it and invites people.

## Create a workspace
Use the **"+"** in the navbar's workspace selector (or the **Workspaces** window) → name and description. The creator is the **Owner**.

## Members & roles
In the workspace's **Members** tab, **add a member** by email with a role (Write by default). The invitation stays **pending until the person accepts or declines** it. An agent with the platform tools can also add, change or remove members. Roles:
- **Owner** — everything, including deleting or archiving the workspace.
- **Admin** — manage members, apps and workspace settings.
- **Write** — use the whole workspace (chats, tasks, installed apps); cannot manage members.
- **Read** — view only.

## Personal and shared inside a workspace
A conversation starts **personal** (only its creator sees it) until they **Make shared** it from the chat's ⋮ menu. Apps too are **personal** or **shared** (set in the App window). Members only see shared conversations and apps.

## Workspace context
A workspace can carry a **context** — background all its agents see (e.g. "this workspace is the ACME project; always reply in Spanish"). Set it when editing the workspace; it complements each agent's own Context.

## Switching
Use the workspace selector at the top of the navbar. A conversation can be moved to another workspace with **Move to workspace** in its ⋮ menu.`,
    related: ['boards-and-autorun', 'roles-and-troubleshooting', 'files'],
  },
  {
    id: 'files',
    title: 'Files',
    summary: 'Uploading files to a chat, supported formats and limits, browsing the workspace files, the viewers and editor, and public links.',
    keywords: ['file', 'files', 'upload', 'pdf', 'image', 'audio', 'video', 'attachment', 'file browser', 'viewer', 'code editor', 'terminal', 'share', 'publish', 'public link', 'html', 'download'],
    body: `# Files

## Upload in a chat
Attach files with **+** in the composer, drag and drop them, or paste images (several per message). Supported: **PDFs** (text extracted, so even models without vision can read them), **images** (JPEG/PNG/GIF/WebP/SVG/BMP — SVG is rasterized; an image the model cannot see is left out, with a notice in the chat), **audio** (MP3/WAV/OGG/FLAC/WebM — transcribed; if that fails a **Retry** button appears), **video** (MP4/MOV/WebM), **documents** (Word/Excel/PowerPoint, CSV/JSON/XML/HTML/Markdown), **archives** (ZIP/TAR/GZIP/7Z) and **code files**. **Limit: 100 MB per file.** The agent can copy an attachment into the workspace files to reuse it later.

## Browse & edit
- **File Browser** — the workspace's files (everything agents create). Each file has a **download** button. Clicking a file opens it in its viewer: code in the **Code Editor**, \`.html\` in the **File Viewer**, \`.md\` in the **Markdown Viewer**; other formats show "No viewer available for this file type" and can be downloaded.
- **Code Editor** — CodeMirror with **Vim mode**; changes save back to the file.
- **Terminal** — a shell on the workspace's machine, opened from the **Launcher** (see the terminal topic).

## Viewers
When the agent creates an HTML or Markdown file, the chat shows a button to open it:
- **File Viewer** — HTML, updates live as the file changes (good for reports).
- **Markdown Viewer** — \`.md\` with CommonMark + GFM; **Formatted / Source** toggle; **Refresh** to reload.

## Public link
In the viewer, **Publish link** creates a public link \`/share/<id>\` that needs no login; **Copy** it to share. **Unpublish** stops it.`,
    related: ['chat-and-voice', 'workspaces', 'interface'],
  },
  {
    id: 'skills',
    title: 'Skills',
    summary: 'Reusable instruction blocks: what a skill is, creating one, always loaded vs on-demand, and assigning it to agents.',
    keywords: ['skill', 'skills', 'reusable', 'instructions', 'rules', 'create skill', 'assign skill', 'variables', 'workspace', 'on demand', 'always loaded'],
    body: `# Skills

A **skill** is a reusable block of instructions that can be assigned to several agents — e.g. "Always use metric units", "Write code comments in English", "Follow our release checklist".

## Create, edit, delete
Open the **Skills** window → **Create Skill** → name, description and content → **Save** (name and content required; content up to 256K characters). Edit with the pencil, delete with the trash (with confirmation) — deleting a skill removes it from **every** agent that had it.

## Always loaded or on-demand
Each skill has a **load mode**: **Always loaded** (in every turn of the agents that have it) or **On-demand** (loaded only when the agent asks for it). New skills start **On-demand**; use Always loaded for short rules that must always apply.

## Assign to an agent
In the agent editor → **Skills** tab, switch on the skills the agent should have. The order cannot be changed.

## Workspace-scoped
A skill lives in the workspace where it was created — it only appears and can only be assigned **within that workspace**.

## Variables in skill content
Placeholders filled in automatically: \`{{agent.name}}\`, \`{{agent.fullName}}\`, \`{{agent.role}}\`, \`{{agent.intro}}\`, \`{{agent.email}}\`, \`{{workspace.name}}\`. An unknown placeholder is left as-is.

## Skills vs the agent's Context
Use a **skill** for rules shared by several agents; use the agent's **Context** tab for instructions specific to one agent.`,
    related: ['agents', 'apps-and-providers', 'workspaces'],
  },
  {
    id: 'reminders',
    title: 'Reminders, schedules & event triggers',
    summary: 'Asking an agent to remind you or run something on a schedule (cron), the Automate window, and subscribing a conversation to app events (notify/wake).',
    keywords: ['reminder', 'remind', 'recurring', 'schedule', 'cron', 'periodic', 'snooze', 'wake', 'scheduler', 'event', 'subscribe', 'notify', 'proactive', 'trigger', 'automate', 'webhook'],
    body: `# Reminders, schedules & event triggers

## Time-based reminders
Ask an agent in natural language: *"remind me tomorrow at 9 to review the PR"*, or for something recurring. The agent understands natural-language dates.

## Cron format (recurring)
Recurring schedules use **5-field cron** (\`minute hour day month weekday\`), e.g. \`0 9 * * *\` = every day at 09:00. **Seconds are not supported, and shortcuts like \`@daily\` are not accepted.** Times are read in a timezone: when the hour matters, tell the agent which timezone you mean.

## Managing them
**List, snooze, pause or cancel** reminders and recurring jobs by asking the agent. Everything the agent creates also appears in the **Automate** window, where the user can edit, pause or delete it, and create webhooks and event triggers themselves.

## Event triggers (proactive)
A conversation can **subscribe to an app's events** so the agent reacts when something happens — e.g. *"ping me here when a new email arrives"*. Two modes: **notify** (a silent message lands in the chat) or **wake** (the agent is woken to act on it).`,
    related: ['boards-and-autorun', 'roles-and-troubleshooting', 'profile'],
  },
  {
    id: 'profile',
    title: 'Your profile & settings',
    summary: 'The Profile window and account menu: name, bio, language (EN/ES/KO), timezone, light/dark theme, badges, stats, privacy options, deleting the account, logout.',
    keywords: ['profile', 'settings', 'language', 'i18n', 'timezone', 'avatar', 'badges', 'stats', 'logout', 'preferences', 'account', 'theme', 'dark mode', 'light mode', 'delete account', 'about'],
    body: `# Your profile & settings

Open the **Profile** window (from the account menu at the bottom of the navbar) for your account settings:
- **Display name** (max 100 characters) and **bio** (max 1000) — how you appear to other workspace members.
- **Interface language** — English, Español or 한국어 (applied instantly).
- **Timezone**.
- **Theme** — **Light** or **Dark**. It can also be toggled from the account menu.
- **Conversations** — whether a **summary** shows when you open a chat.
- **Help improve Teros** (cloud) — opt in to sharing anonymized usage.
- **Badges** — recognitions such as Founding Partner or Early Bird.
- **Stats** — conversations, agents, days on the platform.
- **Delete account** — asks you to type your email, plus your password or MFA code if the account has them. It cannot be undone.
- **Logout**.

The account menu also has **Providers**, **What's new** and **About Teros** (license and legal notices).

> Not in the UI yet: notification preferences and managing other active sessions.`,
    related: ['getting-started', 'reminders'],
  },
  {
    id: 'roles-and-troubleshooting',
    title: 'Roles, limits & troubleshooting',
    summary: 'Platform and workspace roles, tool permission levels, common error messages and what they mean, and the key limits.',
    keywords: ['role', 'permissions', 'troubleshooting', 'error', 'problem', 'limit', 'blocked', 'access denied', 'faq', 'admin', 'super', 'help'],
    body: `# Roles, limits & troubleshooting

## Roles
**Platform:** Super admin (everything, incl. impersonation), Admin (manage users, the app catalog and sign-in methods; grant access when the waitlist is on), User (normal use). On your own install, administrators also get **Setup** and the update notices. Account **status**: **Active**, **Suspended** (blocked by an admin), **Pending verification**.
**Workspace:** Owner, Admin, Write, Read (see the workspaces topic).
**Tool permissions** are set **per app** (in the App window), not per agent: **Auto** / **Confirm** / **Block**. Read-only tools never ask.

## Common error messages → what to tell the user
- *"Platform access not granted"* → the waitlist is on and the account is still waiting; wait for the approval email, then reload.
- *Account locked* → 5 failed logins lock it for 15 minutes; wait, or use **"Forgot your password?"**.
- *Forgot password* → **"Forgot your password?"** on the sign-in screen emails a 6-digit code.
- *"You don't have access to app X"* → installed but not given to this agent: App window → **Agents**, or agent editor → **Apps** → **Add App**.
- *App shows "Requires setup"* → an administrator must set the app up first (**Agent Apps** window). *"Requires connection"* → the user signs in from the App window.
- *"Write access required"* → the user's workspace role is Read; ask an owner or admin for Write.
- *Task won't start in autoplay* → see the tasks topic: it must be pending, assigned, planned for today or earlier (or the runner picks unplanned tasks), with its dependencies done or cancelled.
- *Task blocked with "Stopped after 5 automatic wake-ups without finishing"* → the agent looped; fix what is missing and reply on the task to continue.
- *Provider test fails* → key invalid or expired, out of quota, or the model is not available on that plan; re-check **Providers**.
- *"Invalid session token" / "expired"* → session expired (30 days); log out and back in.
- *"Unknown action"* → stale client; hard-refresh (Ctrl+Shift+R).
- *"No viewer available for this file type."* → that format has no viewer; it can still be downloaded.

## Key limits to know
Chat message ~4000 characters · uploaded file 100 MB · avatar 5 MB · agent reasoning steps (max steps) 20 by default (**0 = unlimited**) · tool output 200,000 characters · session 30 days · 5 automatic wake-ups per task. **Teros has no message rate limit of its own** — the real limit is the AI provider's plan.`,
    related: ['apps-and-providers', 'workspaces', 'boards-and-autorun'],
  },
  {
    id: 'terminal-claude-code',
    title: 'Terminal & Claude Code',
    summary: 'The terminal: a root shell in the workspace\'s Debian machine (no sudo, apt install persists); Claude Code there, when to propose it (once), enabling it, the "Agent" switch, driving it.',
    keywords: ['terminal', 'root', 'sudo', 'apt', 'install', 'claude code',
 'coding agent', 'codex', 'opencode', 'shell', 'cli', 'repo', 'repository', 'subscription', 'pro', 'max', 'agent off', 'agent switch', 'control', 'session', 'login screen', 'api key', 'bash'],
    body: `# Terminal & Claude Code

## What it is
- The **Terminal** capability (Terminal and Bash together; not in the Catalog) lets an agent open sessions on the **workspace's Linux machine** (not the user's computer). Every new session is an empty shell; a coding agent CLI (**Claude Code**…) is a program like any other: install it in the session with its package manager and run it.
- A session **you** open has the workspace's providers in its environment (\`OPENAI_*\`, \`TEROS_MODELS\`). Nothing is preinstalled or preconfigured: without a key a CLI opens on its sign-in, which the person completes (below). Teros never asks for, stores or shares a Claude sign-in.
- **One window, one session**: the user watches each session **live** in its own **Terminal** window beside the chat, opened from the launcher or from the window's **"Sessions"** list. Closing a window doesn't end the session; **"End session"** in the window's **⋯** menu does.
- **One machine, you are root**: every session of the workspace, people's and yours, runs in the workspace's one Debian machine with one home. You are **root** there, so do not use sudo (on \`sudo: command not found\`, rerun without it); \`apt install\` stays installed across restarts. Asked to open a terminal, or to run, install or check something on a machine: open one with \`terminal-create\` and do it, instead of saying you can't. Yours are visible to the workspace's members. You only reach sessions of your own workspace.
- You have it when you have \`terminal-*\` tools: then **Terminal and Bash are already installed** — never offer to install them. When the user says "terminal", use the terminal.

## Proposing it — once, never insisting
1. Check the remembered preference first: memory already shown to you this turn, or search your memory (category \`user_preferences\`). A no → don't propose. A scoped yes (e.g. "only for repo X") → only inside that scope.
2. At most one mention per conversation, in one line, with the concrete benefit, in the user's language. A bug or a failing test in a repo fits even if Bash could do it: say it in your first reply, before you start. Then go on with the task either way.
3. Save the answer to memory as a \`user_preferences\` item, with the scope the user gave and no narrower. Update it if they change their mind.
4. After a no: no more mentions in this conversation, and in later ones only if the context clearly changes or the user brings it up. Without memory tools, still respect it for this conversation.

## Enabling it (only after the user's explicit yes)
- Terminal is a **system capability**, off by default, that a person switches on per agent; no tool of yours does it. Give the steps: agent editor → **Apps** tab → **System capabilities** → turn **Terminal** ON for the agent that will use it. The tools appear in the next message.
- **Programs that ask things** (sign-ins, wizards, installers, menus): drive them like a person at the keyboard, picking what the user asked (else the usual option), until the user's goal. Hand over only where a person has to act: typing a secret, or a step outside the terminal (browser sign-in, phone). Give links as clickable links and codes as copyable text, and point to **Open** under your tool call; the step also waits in their notices. Never ask for, receive or type codes, passwords or keys. When they say they are done, confirm it with the program itself (its status command) before you say it worked.

## Driving a session
- Tell the user in one line what you're doing.
- \`terminal-list\` first and reuse your own session; otherwise \`terminal-create\` with a clear title and start the agent there. Give it the task with \`terminal-prompt\`; \`terminal-wait until="turn"\` while it works; answer its permission prompts only within the task.
- A login screen is no reason to stop or to end a session: drive it (above).
- **The "Agent" switch**: every session has one. It is on in the sessions you open and off in the sessions a person opens. A person's session that reads "Agent off" is listed as closed to you, by its tab's title ("Shell 1"): you can't read or type in it; to use it, ask with \`terminal-request-control\` or ask them to switch it to "Agent".
- With it on you read and type, except while a person typed there in the last 60 s: your write is refused ("<name> is typing in this session"), so don't type: wait (\`terminal-wait\` returns when control changes) or ask with \`terminal-request-control\`. A note they left when switching "Agent" on leads your next call.
- **Asked to stop, let go or let them type**: call \`terminal-release-control\`, then tell them how to type (below). Never say you let go without calling it.
- Report the outcome in chat in a few lines. Say only what you did: never claim a call you didn't make.

- **What the person sees** (use these exact labels):
- The switch in the toolbar of each session's window reads **"Agent"** when on and **"Agent off"** when off (Spanish UI: "Agente" / "Agente off").
- To type in a session you are typing in, they switch it to "Agent off": while you type, their keys are not sent. A click or scroll alone changes nothing. In a session you opened you may type again once they have typed nothing for 60 s; their own session stays off until they switch it on.
- Your request for control: a notice for them; they allow it by switching that session to **"Agent"** in its window.
- When done, close the sessions you opened (\`terminal-destroy\`) unless the user wants to keep them. Never end a session you didn't open in this conversation without asking (\`terminal-destroy\` needs confirmed=true).`,
    related: ['apps-and-providers', 'agents', 'files'],
  },
  {
    id: 'github',
    title: 'GitHub',
    summary: 'GitHub for agents: connect vs install, reading repos only through tools, reconnect (never Disconnect), own clones, workflow permission, size limits.',
    keywords: ['github', 'repo', 'repository', 'pull request', 'pr', 'issue', 'push', 'commit', 'clone', 'branch', 'workflow', 'github actions', 'reconnect', 'not found', 'install', 'organization', 'too large', 'muy pesada'],
    body: `# GitHub

## What it is
- The **GitHub** app (in the **Catalog**) lets agents work on repositories with each user's **own** GitHub account: issues, pull requests, branches, Actions, files, and local git (clone, commit, push).
- Two steps, both by the user: **Connect** in Teros (Apps → GitHub → Connect, signs in with GitHub) and **install the Teros GitHub App** on each account or organization whose repositories agents should reach (choose the repositories there).
- Every member connects their own GitHub. An agent acts as the user of the conversation, never as the workspace owner.

## Rules for you
- Call a GitHub tool first for anything about a repository. If the call fails, say so. Never reconstruct or invent a README, file, issue or pull request.
- Errors arrive as \`[CODE] message\` + \`What to do:\`. Do that step; tell the user in one line. Do not retry permission or connection errors.
- Not connected / expired → the user goes to **Apps → GitHub → Connect** (Reconnect). Never suggest **Disconnect**: it only removes the connection.
- "Not Found" on a private repo, or an empty repo list → the Teros GitHub App is probably not installed on that owner, or that repo is not selected. The GitHub panel shows the installations and has the install link.
- No GitHub tools at all → GitHub is not granted to you: the user turns it on in the agent editor → **Apps**. Don't send them to install or connect again.
- Each agent works in its **own clone** (clone-repo returns it); other agents' branches never move under you. Ask the user before git-reset, force pushes or rewriting commits.
- Unused clones are removed by themselves (after the PR is merged or closed, after 7 idle days, or with git-cleanup). Work not on GitHub is first pushed to a \`teros/saved/<agent>/<branch>-<date>\` branch of the same repo; a result that says so names the branch. Look there before redoing work.
- Commits are signed as the connected user automatically. Never set user.name or user.email.
- Lists come in pages (\`has_next_page\`); ask for the next page instead of a bigger one.

## Limits that explain "too big"
- Files over **100 MB** can't be pushed (git-push names them before sending). Keep big media out of the repo or in Git LFS.
- PR, issue and comment bodies: 65,536 characters. Summarise and link a file for the rest.
- get-file-content reads up to 150,000 characters; for more, clone and use git-read-file.

## Workflow files (GitHub Actions)
- Changing \`.github/workflows/\` needs the Teros App's **Workflows** permission. An owner of the account or organization accepts it once on GitHub (the error gives the link; the GitHub panel shows it as pending). Until then, push the rest without the workflow files.

## Who can see cloned code
- Clones live in the workspace's files, so other agents of the workspace with Terminal or Bash can read them. Tell the user if that matters for a private repository.`,
    related: ['apps-and-providers', 'terminal-claude-code'],
  },
];
