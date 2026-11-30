# mca.teros.browser — Browser

Browser automation MCA (user-facing name: **Browser**; powered by Playwright under the hood).

## Description

This MCA provides browser automation capabilities within the Teros MCA architecture. It enables web scraping, testing, and interaction with web pages.

## Features

- **Browser Navigation** - Navigate to URLs and control page flow
- **Element Interaction** - Click, type, fill forms, select options
- **Screenshots** - Capture full page or element screenshots
- **JavaScript Execution** - Run custom scripts in browser context
- **Network Monitoring** - Track requests and responses
- **Console Logging** - Access browser console messages
- **Tab Management** - Create, close, and switch between tabs
- **PDF Generation** - Print local HTML or URLs to high-fidelity PDFs

## Tools (35)

### Visible tabs / Browser window

- `browser-view` - Show a URL in the visible Browser window
- `browser-open-tab` - Open a tab in the Browser window
- `browser-list-tabs` - List the open tabs
- `browser-close-tab` - Close a tab
- `browser-use-tab` - Make a tab the active one
- `browser-control` - Hand control of the window to the user, or take it back
- `browser-suggest` - Suggest an action on the current page

### Automation

- `-health-check` - Verify the browser runtime
- `browser-navigate` - Navigate to a URL
- `browser-navigate-back` - Go back to previous page
- `browser-snapshot` - Get accessibility snapshot of the page
- `browser-click` - Click elements
- `browser-type` - Type text into elements
- `browser-fill-form` - Fill multiple form fields at once
- `browser-select-option` - Select dropdown options
- `browser-hover` - Hover over elements
- `browser-drag` - Drag and drop between elements
- `browser-press-key` - Press keyboard keys
- `browser-take-screenshot` - Take screenshots
- `browser-evaluate` - Execute JavaScript in page context
- `browser-run-code` - Run browser automation code snippets
- `browser-close` - Close the browser
- `browser-resize` - Resize browser window
- `browser-wait-for` - Wait for text, element, or time
- `browser-console-messages` - Get console logs
- `browser-console-errors` - Get console errors
- `browser-console-clear` - Clear the console
- `browser-network-requests` - Get network activity
- `browser-handle-dialog` - Handle alert/confirm/prompt dialogs
- `browser-file-upload` - Upload files
- `browser-tabs` - Manage browser tabs
- `browser-install` - Install browser binaries
- `browser-start-recording` / `browser-stop-recording` - Record page video
- `browser-emulate-device` - Emulate device viewports
- `browser-html-to-pdf` - Generate a high-fidelity PDF from local HTML or URL (painted margins, dark-background safe)

## Saving Files (Screenshots, etc.)

When saving screenshots or other files, **always use the `/workspace` directory**. This is the shared volume accessible by all MCAs.

```
# ✅ Correct - saves to shared volume
browser-take-screenshot filename="/workspace/screenshot.png"

# ❌ Wrong - saves inside container, not accessible to other MCAs
browser-take-screenshot filename="/tmp/screenshot.png"
browser-take-screenshot filename="screenshot.png"
```

Files saved to `/workspace` can then be used by other MCAs like `messaging` to send images to the user.

## Type

System MCA - Shared browser automation infrastructure

## Configuration

No credentials required. Browser binaries are pre-installed in the Docker image.
Optionally set a proxy via `.secrets/mcas/mca.teros.browser/credentials.json`
(`BROWSER_PROXY_SERVER`, `BROWSER_PROXY_SERVER_USERNAME`,
`BROWSER_PROXY_SERVER_PASSWORD`).
