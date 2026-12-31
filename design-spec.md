# Design spec

## Colour

| Token | Light | Dark | Used for |
|---|---|---|---|
| `paper` | `#F7F6F2` | `#131211` | Page and surface background |
| `ink` | `#1B1A18` | `#E6E4DE` | Text, icons, primary buttons. Dark is a soft white, 13.8:1 on `surface`: brighter text glows at its edges on a dark screen |
| `stamp` | `#1F7A4D` | `#2D9B5E` | Confirmation, success, primary accent, focus ring |
| `perforation` | `#DAD6CC` | `#2A2925` | Dividers, card outlines, decorative borders |
| `alert` | `#C0432A` | `#EF4444` | Errors and destructive actions |
| `muted` | 65% `ink` over `paper` | 65% `ink` over `paper` | Secondary text, captions, placeholders |
| `border-strong` | 55% `ink` over `paper` | 42% `ink` over `paper` | Input and control borders. Dark is lower so fields don't glow: still 3.3:1 on `surface` and 3.5:1 on `paper` |
| `border-active` | `ink` | 60% `ink` over `paper` | The border of a hovered control and of a selected item. Dark is lower so a selection doesn't show as a white frame |
| `surface` | `#FEFDFC` | `#1A1917` | Cards, toolbar groups, inputs |
| `tint` | `#EEECE5` | `#26251F` | Badges, counts, secondary buttons, segmented-control track |
| `stamp-tint` | `#E6EEE9` | `#17281E` | The active workspace chip |
| `draft` | `#E67700` | `#FCC419` | An event that is a draft: the status dot and a frame round its status. Never text: light is 3.0:1 on `surface`, enough for a mark, not for words. [Open Color](https://yeun.github.io/open-color/) 1.9.1 (MIT) yellow 9 / yellow 5 |

### Data colours

For telling things of the same kind apart, such as ticket types in a count. Never for state: success is `stamp`, errors are `alert`. Taken from [Open Color](https://yeun.github.io/open-color/) 1.9.1 (MIT). Each meets 3:1 against `perforation` (a bar's track) and `surface` (a card) in its theme. Red is left out because it reads as an error, grey because it reads as "the rest", and orange and yellow because no Open Color shade of either reaches 3:1 on the light track.

| Token | Light | Dark | Open Color |
|---|---|---|---|
| `series-1` | `stamp` | `stamp` | (the brand green) |
| `series-2` | `#1971C2` | `#4DABF7` | blue 8 / blue 4 |
| `series-3` | `#C2255C` | `#F783AC` | pink 8 / pink 4 |
| `series-4` | `#7048E8` | `#B197FC` | violet 7 / violet 3 |
| `series-5` | `#0B7285` | `#3BC9DB` | cyan 9 / cyan 4 |
| `series-rest` | `muted` | `muted` | Everything past the fifth |

Series are given biggest first, and every chart lists each item by name and number in text, so colour is never the only way to tell them apart.

### Pass colours

The guest's ticket pass, and its preview on the Tickets page. Used only on the pass, never for the interface around it. Taken from [Open Color](https://yeun.github.io/open-color/) 1.9.1 (MIT), indigo.

| Token | Light | Dark | Open Color | Used for |
|---|---|---|---|---|
| `pass` | `#364FC7` | `#3B5BDB` | indigo 9 / indigo 8 | The pass background |
| `on-pass` | `#FFFFFF` | `#FFFFFF` | white | Text on the pass: 6.8:1 light, 5.7:1 dark |
| `on-pass-muted` | `#DBE4FF` | `#EDF2FF` | indigo 1 / indigo 0 | Secondary text on the pass: 5.3:1 light, 5.1:1 dark |
| `pass-line` | `#748FFC` | `#748FFC` | indigo 4 | The tear line and dividers on the pass; decorative, never text |

### Pass designs

The designs an organizer picks for a ticket's pass: Classic (the pass colours above, light values) and 20 drawn designs, all in `packages/core/src/pass-designs.ts`. Each design's ground, shapes and text colours are artwork, like the logo files. They stay inside the pass, and nothing in the interface samples them.

- **A pass is the same in both themes.** It is printed, emailed and scanned, so it never follows the viewer's light or dark mode.
- **Accent:** a design's own, or one of the data colours above, `series-1` to `series-5`: their light values on a light design, their dark values on a dark one.
- **Default:** a ticket with no design chosen gets Midnight Orbital with the `series-1` accent (the brand green; `#2D9B5E` on this dark design).
- **Text on a pass** is one of three colours its design names: ink, soft (secondary) or the accent. The editor warns below 4.5:1 against the design's ground, or 3:1 for large text (26 px and up).
- **The entry code** is always dark modules on a light tile, as everywhere else: `ink` on `surface`.

### Certificate colours

A certificate is the organizer's own picture with each guest's details printed on it (`packages/core/src/certificate-design.ts`). The picture is artwork, like the logo files. The colour of the text printed on it is part of that artwork too: any colour the organizer picks, written as `#rrggbb`, so it can match their design. Nothing in the interface samples either.

- **A certificate is the same in both themes.** It is printed and shared, so it never follows the viewer's light or dark mode.
- **A new text layer** starts in `ink`'s light value, `#1B1A18`.
- **The verify code** is always dark modules on a light tile: `ink` on `surface`, as the entry code.
- **Faces** printed on a certificate: Playfair Display (the guest's name, by default), Great Vibes, IBM Plex Serif, IBM Plex Sans (small print, by default) and Bricolage Grotesque. All under the SIL Open Font License. The interface itself keeps the faces in Typography.

### Logo tiles

A partner or sponsor's logo, on the public event page and its Partners & Sponsors tab. Logos are drawn for a light background, so the tile stays light in dark mode, where a dark logo would vanish on `surface`. The logo is artwork, like the logo files: nothing in the interface samples it.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `logo-tile` | `#FEFDFC` | `#E6E4DE` | The tile behind a logo. Dark is a soft white (the dark `ink`), so a row of tiles doesn't glare |
| `on-logo-tile` | `#1B1A18` | `#1B1A18` | A sponsor's name in place of a missing logo: 17.1:1 light, 13.7:1 dark |

### Event page colour

An organizer may give their public event page (`/event/[slug]`) its own colour: one colour, or a linear or radial gradient of two (`packages/core/src/event-theme.ts`). It is their event's identity, like a poster, so it is the one place an interface colour comes from outside this file. The values below are how it is turned into colour; the organizer's pick is never written into CSS as it is.

- **What takes it:** the accent (`stamp`: buttons, links, focus rings, the selected ticket, badges, the map pin), `stamp-tint`, a light wash on the page background, and a fixed, gentle tint on cards (`surface`), `tint` and `perforation`. A gradient fills only the page wash and the main button.
- **Readable, always:** each colour keeps its hue and moves in lightness (OKLCH) until it reads at 4.5:1 or more on the card and under the button's text, in light and in dark mode. Button text is `paper`, as on every primary button: `#F7F6F2` in light mode, `#131211` in dark.
- **The tints**, in OKLCH, from the organizer's hue, chroma capped:

| | Light L | Dark L | Chroma at most |
|---|---|---|---|
| Page wash | 0.95 | 0.19 | 0.025 |
| `surface` | 0.975 | 0.226 | 0.03 |
| `tint` | 0.93 | 0.28 | 0.03 |
| `perforation` | 0.87 | 0.32 | 0.025 |
| `stamp-tint` | 0.94 | 0.27 | 0.05 |

- **Never:** the dashboard, emails, passes, certificates or the organization page; status colours (`alert` stays red); text colour (`ink`, `muted`) and the type, spacing and layout stay as they are.
- **No colour chosen** is the page as this file describes it.

### Dashboard backdrop and cards

Behind every dashboard screen (`/dashboard` and below), the public event page (`/event/{slug}`), the events directory (`/events`) and an organization's page (`/{handle}`): a dot grid with a soft green glow at the top corners, fading out toward the bottom of the window. It fills the space between cards so each card reads as its own block. It is only ever behind the page, never inside a card. The other public pages (home, legal, sign-in) don't use it.

All of it is mixed from the colours above, so it follows the theme:

| Token | Light | Dark | Used for |
|---|---|---|---|
| `backdrop-glow` | 14% `stamp` over transparent | 10% `stamp` over transparent | The glow at the top left (full strength) and top right (70%) |
| `backdrop-dot` | 22% `ink` over transparent | 10% `ink` over transparent | The dots: a 28 px grid of 2.3 px dots, plus a fainter grid at 55% strength offset by 14 px |
| `card-edge` | 22% `ink` over `paper` | 12% `ink` over `paper` | The outline of a top-level card |

- **The fade:** full strength over the top 42% of the window, gone by 96%.
- **Cards stay solid `surface`**, so no dot ever shows behind text. A top-level card (one that sits on the backdrop) gets a `card-edge` outline and a soft shadow. Things inside a card keep their `perforation` outline and get no shadow.
- **No blur.** It costs too much on low-end phones.
- **Light from above.** A top-level card has a thin highlight along its top edge, and in dark a faint glow fading down from it, so it reads as a raised object rather than an outline.

### Depth for controls

Buttons stand up from the card; fields are set apart by their fill and a single edge, with no inner shadow (the owner removed it on 2026-12-21: inside an outline it drew a bevelled double line). Mixed from the colours above, like the backdrop.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `card-light` | 90% `surface` over transparent | 7% `ink` over transparent | The highlight on a card's top edge |
| `raise-fill` | `surface` | 10% `ink` over `surface` | The face of a secondary button and an avatar |
| `raise-light` | 90% `surface` over transparent | 16% `ink` over transparent | The highlight on a raised control's top edge |
| `raise-shade` | 14% `ink` over transparent | 45% black | The small shadow under a raised control |
| `sunk-fill` | `paper` | `tint` | Inside a text field. Light: darker than the card. Dark: one step lighter, a soft filled shape with no outline (see `field-edge`) |
| `field-edge` | `border-strong` | transparent | A text field's resting outline. Dark has none: the owner chose a filled field with no outline (2026-12-21), after comparing it with the 3.3:1 and 2.1:1 outlines on the Event Page |

- **Pressed sinks:** a pressed raised control loses its shadow and highlight, as if pushed in.
- **Field edges:** in light a field keeps its `border-strong` outline (3:1), so it is found by its edge. In dark it has none at rest: the `tint` fill, the label above it and the placeholder inside mark it. The edge comes back as `border-active` on hover, as the `stamp` focus ring, and as `alert` on an error.
- **Known gap:** the dark fill is only 1.14:1 against the card, below the 3:1 that WCAG 1.4.11 asks of a field shown by its fill alone ([W3C, Text input using background color](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)). This is a decision, not an oversight; revisit it if the accessibility review flags it.

- **Dark is quieter.** On a dark screen a bright pattern and bright outlines tire the eyes, so the dark glow, dots and card edges are fainter than the light ones: a texture, not a pattern.

## Typography

| Role | Font | Used for |
|---|---|---|
| Display | Bricolage Grotesque | H1, H2, H3 |
| Body | IBM Plex Sans | All other text, including numbers and currency symbols |
| Mono | IBM Plex Mono | Ticket codes, IDs, tokens, the dates and counts on event cards and filters, and card labels on the public event page |

**Card labels** on the public event page ("ABOUT EVENT", "HOSTED BY") are Caption in IBM Plex Mono, weight 500, uppercase, letter-spacing 0.08em, in `muted`. The words are written in sentence case in the markup and made uppercase by style, so screen readers don't spell them out letter by letter.

| Style | Desktop | Tablet | Mobile | Line height | Weight |
|---|---|---|---|---|---|
| H1 | 36 px | 32 px | 28 px | 1.15 | 700 |
| H2 | 26 px | 24 px | 22 px | 1.2 | 700 |
| H3 | 18 px | 18 px | 17 px | 1.3 | 700 |
| Large | 16 px | 16 px | 16 px | 1.45 | 400 |
| Body | 15 px | 15 px | 15 px | 1.5 | 400, 500 for emphasis and buttons |
| Card title | 15 px | 15 px | 15 px | 1.3 | 700 |
| Small | 13 px | 13 px | 13 px | 1.4 | 400, 500 for emphasis and buttons, 700 for names |
| Caption | 12 px | 12 px | 12 px | 1.35 | 400, 500 for buttons, 700 for emphasis |
| Micro | 11 px | 11 px | 11 px | 1.3 | 400 |
| Input | 15 px | 16 px | 16 px | 1.5 | 400 |

A compact scale, close to other ticketing consoles: most of the interface is Body and Small. **Input** is the text typed into fields: 16 px wherever the screen may be touched, because phone browsers zoom into a field set smaller, and Body size with a mouse and keyboard.

**Helper text** (the line under a field or switch) is Caption in `muted`, and is written only when it tells the person something the label doesn't: a consequence, a limit, or where the result goes. A line that repeats the label is left out.
