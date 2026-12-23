# CloudVault dashboard design

The dashboard is a working surface for finding and organizing files. The supplied [Dribbble shot](https://dribbble.com/shots/26396125-CloudVault-Cloud-Storage-Dashboard-UI) and companion image were inaccessible. The dashboard follows the layout in the project brief and the CloudVault palette established during planning.

## Layout and behavior

```text
┌───────────────┬──────────────────────────────────────────────┐
│ CloudVault    │ Search files and folders    Uploads Account │
│ My Drive      ├──────────────────────────────────────────────┤
│ Recent        │ My Drive                  New folder Upload │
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
- Native dialogs handle rename, move, copy, permanent deletion, file previews, and sharing. A single Move to Trash action offers Undo. Activity displays user, collaborator, and worker actions with dates.
- At narrow widths the sidebar becomes a modal drawer, the recent cards stack, and the table keeps name, selection, and actions visible. Secondary file metadata moves beneath the name. Each overlay contains its own scrolling.

## Uploads, previews, and sharing

- Writable folders accept the file picker and drag-and-drop. The manager stays visible across drive views and displays confirmed parts, transfer speed, and estimated time remaining. Pause, resume, and retry operate on the same session. Cancel prompts for confirmation. After reopening the drive, reselect the original file to continue.
- The file inspector combines a preview with Details, Version history, and Activity. It displays raster images, browser-native PDFs, bounded text with syntax highlighting, and browser-native audio and video. Unsupported files show their type and size and offer an attachment download when permitted.
- The history shows current and historical storage totals, size, change note, date, selected version previews, and individual downloads. Editors can upload or restore a version. Owners can delete older versions. A restore copies the historical bytes into a new latest version and displays copy progress for large objects.
- Owners can grant Viewer or Editor access by registered email, change or remove direct access, and create or revoke links. Recipients can browse a shared folder and open permitted previews or downloads. Private links ask visitors to sign in with an account that has access.
- Progress bars have accessible names. A polite live region announces transfer state changes, and a striped pattern distinguishes incomplete chunk groups. Native dialogs contain keyboard focus and close with Escape. The inspector stacks below its preview on narrow screens.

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

The system theme applies until an appearance is chosen. Dark mode uses progressively lighter surfaces for raised UI and lighter, lower-chroma accents for controls. Reduced-motion settings disable dialog entrances, upload panel entrances, and press scale. The 4px spacing base, control and card radii, and semantic light and dark values are defined in [globals.css](../apps/web/src/app/globals.css).

Declared token contrast measured 14.74:1 and 12.76:1 for primary text on the content surface, 5.94:1 and 9.01:1 for secondary text on the canvas, and 7.19:1 and 8.79:1 for the primary action label. Focus indicators on the content surface measured 5.91:1 and 10.34:1. Control borders against the search field surface measured 3.36:1 and 4.72:1. Values are listed in light and dark order.

## Preview and verification

Start the API and run `bun run dev:web`, then open [the dashboard](http://localhost:3000). Sign in with the seeded local account. Switching to grid, opening a nested folder, and visiting Storage show the file, hierarchy, and usage layouts. Use the theme control to inspect both appearances.

Start a multipart transfer, pause it after a completed chunk, reload, and reselect the original file. Upload a second version, preview and restore the first, then create a link and open it in a separate browser session. A second account can verify that Viewer and Editor grants expose different actions.

The production Webpack build verified the App Router routes. A request-injection fixture exercised sign-in, registration, list, grid, search, nested folders, activity, storage, and the share landing page from a copied standalone build. It also checked the anonymous drive redirect and the presence of referenced static assets. Tests cover form labels, viewer actions, quota semantics, recovered uploads, acknowledgment and completion retries, and capped text previews.

## Phase 10 interface audit

The review covered authentication, drive navigation and lists, storage, upload recovery, the file inspector, and shared links. The source review included their available loading, empty, error, and narrow-width states. It used the App Router components, Tailwind reset, Geist, theme token declarations, and this guide.

| Domain | Evidence inspected | Result |
| --- | --- | --- |
| Accessibility | Named buttons and progress bars, dialog and drawer focus, shared navigation and password errors, and menu and disclosure states. | Two focus findings fixed. Live keyboard and screen-reader checks remain pending. |
| Layout | Header, upload tray, drive table, and inspector CSS at the narrow breakpoints. | Two findings fixed. Browser reflow and zoom remain pending. |
| Writing | Auth, upload, share, and recovery copy and the actions paired with it. | The revoked-link message now gives a recovery path. |
| Typography | Field and metadata sizes, numeric figures, truncation, and wrapping. | One mobile field-size finding fixed. |
| Colors | Declared light and dark text, status, control, focus, and syntax pairs. | Tested pairs meet their applicable contrast threshold. Rendered contrast remains pending. |
| UI | Shared button borders, focus outlines, preview surfaces, and selected states. | The active layout has a border cue. |
| Motion | Modal and upload entrances, press scale, theme transitions, and reduced-motion queries. | Theme-switch transitions suppressed. Interactive review remains pending. |

| Severity | Domain | Location | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| High | Accessibility | [Upload manager](../apps/web/src/components/uploads/upload-manager.tsx) | Opening from the header left focus at the trigger. An expanded panel could cover subsequent drive controls. | Focus moves to the tray's disclosure. Escape and focus leaving the tray collapse it. The collapsed tray has reserved scroll clearance. | Keyboard access and focus visibility under WCAG 2.1.1 and 2.4.11. |
| High | Accessibility | [Shared view](../apps/web/src/components/sharing/shared-view.tsx) | Loading a child or submitting a password removed the focused control. | Child navigation focuses the destination heading. A failed password focuses the field and links its error. | Focus order and field error identification under WCAG 2.4.3 and 3.3.1. |
| High | Writing | [Shared view error handling](../apps/web/src/components/sharing/shared-view.tsx) | An unavailable root share suggested repeating the same request. | Readers with an unavailable root link can ask the sender for a replacement. Readers in a child can return to the shared root. | A revoked or expired link requires a new token. |
| Medium | Layout | [Header and inspector styles](../apps/web/src/app/globals.css) | The three account controls compressed the inline search field at narrow widths. Inspector details created a second scroll region. | Narrow layouts wrap the account controls onto a separate row. The dialog handles inspector scrolling. | Search has room for input, and inspection uses one outer scroll surface. |
| Medium | Typography | [Mobile form rules](../apps/web/src/app/globals.css) | The share and version forms used 14px text in some inputs. | Text inputs and role selects in the overlay forms use 16px at mobile widths. | Small editable fields can trigger input zoom on iOS. |
| Medium | UI | [Layout switch](../apps/web/src/app/globals.css) | The active grid or list control used foreground and background changes. | A visible control border indicates the current layout. | The selected state has a shape cue alongside color. |
| Low | Motion | [Theme toggle](../apps/web/src/components/theme-toggle.tsx) | Background transitions could run during theme changes. | The brief theme swap disables transitions while the new styles apply. | The appearance changes as one action. |

Computed light and dark ratios from declared pairs include 3.70:1 and 5.10:1 for control boundaries on the content surface, 6.09:1 and 6.32:1 for the accent on the selected surface, and 6.66:1 and 7.67:1 for destructive button labels. Tested code token colors reach at least 6.05:1 on the preview surface.

**Verification.** `bun run check` passed with 43 tests including a regression for the upload disclosure label and controlled panel. `NEXT_TELEMETRY_DISABLED=1 bun run build:web --webpack` passed. Chromium failed to initialize its sockets in the managed session. Live focus order, assistive-technology announcements, 320px reflow, 200% zoom, and screenshots remain pending. The source and static-render review found no outstanding high-severity issue in its inspected scope.

## Next.js performance audit

The whole-app Turbopack command `bun run --cwd apps/web next analyze --output --snapshot phase-10-before` failed while binding the PostCSS worker port. The fallback compared a Webpack build of `5b9b669` to the final Webpack build. Each row sums unique JavaScript files referenced by the rendered document's script tags, compressed individually with gzip level 6. The measurement excludes legacy `nomodule` scripts, CSS, inline React Server Component data, and subsequent chunks.

| Rendered route | Before | After | Change |
| --- | ---: | ---: | ---: |
| Sign-in and registration | 142,651 B | 142,911 B | +260 B |
| Public share | 144,358 B | 144,791 B | +433 B |
| Drive list, grid, search, folder, activity, and storage | 164,626 B | 164,990 B | +364 B |

The file inspector, share settings, public media preview, and text renderer remain interaction-dependent. The final Webpack loadable manifest maps them to chunks of 5,151 B, 3,018 B, 1,363 B, and 1,123 B respectively, absent from the initial drive and share script sets. The audit kept these existing boundaries. The changes in the initial scripts include the focus and recovery fixes. The standalone output also traces production runtime dependencies for container delivery.

The drive server memoizes session and quota reads per request and fetches folder data in parallel. A request-injection pass measured the referenced assets and confirmed the rendered routes. The analyzer graph and browser request timings remain pending, so the audit leaves route-time bottlenecks and module-level byte attribution unresolved.

**Client dependency scan.** Inspected client import boundaries and searched emitted JavaScript for the server API module and package markers for Fastify, the AWS S3 SDK, ioredis, and BullMQ. The scan found no matching marker or source evidence of a client-imported Server Action. A minified marker scan has limited coverage. The analyzer failure blocked module-to-output attribution, reachability analysis, and a community and min-cut pass.
