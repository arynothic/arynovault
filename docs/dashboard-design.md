# CloudVault dashboard design plan

The dashboard is the working surface for finding files, organizing folders, and managing transfers. The supplied [Dribbble shot](https://dribbble.com/shots/26396125-CloudVault-Cloud-Storage-Dashboard-UI) and its companion image were inaccessible during planning. This direction follows the dashboard structure in the brief. The visual values below are proposed CloudVault tokens.

## Layout

```text
┌───────────────┬──────────────────────────────────────────────┐
│ CloudVault    │ Search files                     Account   │
│ My Drive      ├──────────────────────────────────────────────┤
│ Recent        │ My Drive / Projects               Upload   │
│ Starred       │ Recent files                                 │
│ Shared with me│ [file]    [file]    [file]                    │
│ Trash         │ Files                 Filter   Sort   View  │
│ Uploads       │ Name                       Size    Modified │
│               │ [folder] Design                              │
│ 1.2 GB of 5 GB│ [file]   Brief.pdf                           │
│ [quota meter] │                        [ Uploads   2 active ]│
└───────────────┴──────────────────────────────────────────────┘
```

The active destination, breadcrumb, and first column share one leading edge. Recent files get a shallow row of quick-access cards above the file browser. The current browser view owns the content area and keeps selection, sorting, and permissions visible. The segmented quota meter and the upload manager share category labels and exact counts. The manager shows which parts have arrived and how to resume a paused upload.

On narrow screens the sidebar moves into an accessible navigation dialog, file rows prioritize name and actions, and preview and sharing dialogs expand to fit the viewport. The upload manager collapses to a status control and expands into a scroll-contained sheet. Use logical properties, a shared 4px spacing base, flexible text tracks, and a detail view for full filenames. Group related controls more tightly than adjacent sections.

## Proposed visual tokens

Use Geist with a system sans-serif fallback. Start with a 13px metadata role, 14px control role, 16px body role, and 20px and 28px heading roles. Give mobile form inputs at least 16px. Use tabular figures for sizes, quota, transfer rates, and ETA. Align numeric table cells consistently. Keep filename text selectable and readable in mixed text directions.

| Role | Proposed value | Use |
| --- | --- | --- |
| Canvas | `#F4F6F4` | Navigation and app background |
| Surface | `#FFFFFF` | File browser and raised panels |
| Text | `#182723` | Names and primary content |
| Secondary text | `#51675F` | Metadata and helper text |
| Action and focus | `#176458` | Upload action, selection cues and focus indicators |
| Decorative divider | `#D8E2DD` | Quiet dividers between rows |

The declared text pairs measure 14.29:1 and 15.52:1 for primary text on canvas and surface, and 5.60:1 and 6.08:1 for secondary text. White on the action fill measures 7.00:1, and the action color against the canvas measures 6.44:1. Control boundaries and theme variants will be measured in the rendered UI. File-type accents and statuses will also carry a label or icon. The dark theme should remap semantic roles to lighter elevated surfaces and lower-chroma accents, with contrast verified again in that theme.

Use restrained radii, one consistent stroke icon family, structural dividers around dense information, and depth on floating overlays. Keep frequent actions immediate. Use short drawer transitions to orient users, static status cues alongside motion, and a reduced-motion alternative.

## Behavior and review

- Every upload starts with either the file picker or drag and drop. The manager announces meaningful milestones through a persistent live region and exposes pause, resume, retry, and cancel controls.
- Use native links, buttons, form controls, landmarks, and modal dialogs where possible. Preserve focus on modal close, show keyboard focus, and expose a keyboard path to all file actions.
- Give skeleton, empty, filtered-empty, permission-denied, and failed views separate copy. Use “Move to Trash” for reversible removal and “Delete permanently” for the destructive confirmation. Keep action labels stable through success and error states.
- Keep private fetches server-side where practical. Put search, sorting, and filters in the URL, isolate client state around interactive controls, and load heavy preview renderers when opened. Establish a build and route baseline before tuning.
- During dashboard verification, inspect rendered states at 320px, 768px, 1024px, and 1440px, at 200% zoom, and with keyboard, screen reader, reduced motion, and both appearances. Review findings in order of user impact and use rendered evidence for visual claims.
