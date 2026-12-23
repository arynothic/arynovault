# CloudVault dashboard design

The dashboard is a working surface for finding and organizing files. The supplied [Dribbble shot](https://dribbble.com/shots/26396125-CloudVault-Cloud-Storage-Dashboard-UI) and companion image were inaccessible. The dashboard follows the layout in the project brief and the CloudVault palette established during planning.

## Layout and behavior

```text
┌───────────────┬──────────────────────────────────────────────┐
│ CloudVault    │ Search files and folders          Account   │
│ My Drive      ├──────────────────────────────────────────────┤
│ Recent        │ My Drive                         New folder │
│ Starred       │ Quick access                                │
│ Shared with me│ [recent folder]    [file]    [file]          │
│ Trash         │ Files and folders           Sort    View    │
│ Activity      │ [All items] [Folders] [Images] [Documents]   │
│               │ Name               Type       Modified Size │
│ Storage       │ [folder] Brand assets                        │
│ [quota meter] │ [file]   Launch brief.pdf                     │
└───────────────┴──────────────────────────────────────────────┘
```

- The sidebar groups drive destinations and ends with a segmented storage meter. Its segments use the same file categories as the list and open a full breakdown of used, reserved, history, available, and Trash bytes.
- The search field searches all accessible files and folders. Ctrl+K and Cmd+K focus the field. A folder breadcrumb is limited to the hierarchy the current account is authorized to see.
- Quick access uses recent API items. The browser supports grid or list layout, sort order, type filters, selection, and keyset pagination. The URL preserves the current browsing state. Role labels explain access on shared items.
- Native dialogs handle rename, move, copy, and permanent deletion. File details expose the full name and current download. A single Move to Trash action offers Undo. Activity displays user, collaborator, and worker actions with dates.
- At narrow widths the sidebar becomes a modal drawer, the recent cards stack, and the table keeps name, selection, and actions visible. Secondary file metadata moves beneath the name. Each overlay contains its own scrolling.

Phase 9 extends this shell with resumable uploads, rich file previews, version history, and sharing controls.

## Visual tokens

Geist is served locally. The type scale uses 13px metadata, 14–16px controls, 20px section headings, and a page title that scales from 28px to 38px. Storage usage, dates, and file sizes use tabular figures. Long names can be opened in the details dialog.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas | `#F6F8F5` | `#101913` |
| Navigation surface | `#EEF3EE` | `#15221B` |
| Content surface | `#FFFFFF` | `#1B2921` |
| Primary text | `#192C22` | `#E4EEE7` |
| Secondary text | `#506459` | `#A8BDAD` |
| Primary action | `#256248` | `#A9D5B8` |
| Focus indicator | `#217153` | `#A6E3BC` |

The system theme applies until an appearance is chosen. Dark mode uses progressively lighter surfaces for raised UI and lighter, lower-chroma accents for controls. Reduced-motion settings disable the dialog entrance and press scale. The 4px spacing base, control and card radii, and semantic light and dark values are defined in [globals.css](../apps/web/src/app/globals.css).

Declared token contrast measured 14.74:1 and 12.76:1 for primary text on the content surface, 5.94:1 and 9.01:1 for secondary text on the canvas, and 7.19:1 and 8.79:1 for the primary action label. Focus indicators on the content surface measured 5.91:1 and 10.34:1. Control borders against the search field surface measured 3.36:1 and 4.72:1. Values are listed in light and dark order.

## Preview and verification

Start the API and run `bun run dev:web`, then open [the dashboard](http://localhost:3000). Sign in with the seeded local account. Switching to grid, opening a nested folder, and visiting Storage show the file, hierarchy, and usage layouts. Use the theme control to inspect both appearances.

The production Webpack build verified all App Router routes. A request-injection fixture exercised the built sign-in, registration, list, grid, search, nested folder, activity, and storage pages. It verified that a request without a session redirects to sign-in. The fixture supplied API responses. Markup tests cover form labels, viewer actions, quota semantics, and link state. A separate check invoked the built API proxy and verified login cookie forwarding and request-size enforcement. Browser screenshots, pointer and keyboard behavior, screen-reader announcements, and zoom remain unverified in the restricted session because Chromium and Firefox could not start and the local server could not bind a port.
