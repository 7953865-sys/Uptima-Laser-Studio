# Making a PiLight theme

PiLight's colors come from a **theme**. Four are built in:

| Theme | Look |
|---|---|
| **PiLight** (default) | White and light gray, with the logo's slate green for selections and its gold for highlights (dark: black and charcoal, same green and gold) |
| **Midnight Blue** | The original dark blue look (dark only) |
| **High Contrast** | Black on white, strong borders, for bright rooms and tired eyes (light only) |
| **Workshop** | Neutral gray with a green accent, and a white work area in both versions |
| **Moss** | Gray-green with a sage accent |
| **Anodized Blue** | Cool blue-gray with a bright blue accent |
| **Copper** | Warm brown with a copper accent |
| **Patina** | Blue-green with a teal accent |
| **Amethyst** | Gray-violet with a lilac accent |
| **Garnet** | Gray-rose with a red accent |
| **Ember** | Warm charcoal with a red-orange accent |
| **Laser Orange** | Warm charcoal with a bright orange accent |
| **Brass** | Olive-gray with a gold accent |
| **Denim Apron** | Denim blue and cream: cream panels round a denim surround (light), denim panels round a cream work area (dark) |
| **Phosphor** | Deep teal with a mint accent; the dark version has a near-white work area |
| **Drafting Paper** | Cream paper with a blue-ink accent and a pale blue grid |

Each theme has a light and a dark version (except Midnight Blue and High
Contrast). Pick one in **PiLight ▸ Preferences… ▸ General ▸ Themes**: the
Theme list has three branches, **Custom** (your own theme files), **Light** and
**Dark**, each theme with a chip of its colors. Turn on **Match the system's
light or dark mode** and PiLight uses the theme's light or dark version as your
computer does (Moss ↔ Moss Dark); a theme with one version stays as it is. The
window changes as you choose; **Cancel** puts the old theme back, **OK** keeps
the new one.

## The theme editor (no files needed)

In **Preferences ▸ General ▸ Themes**, choose a theme and press **Edit colors…**.
The theme editor opens at the side of the window:

- every color is listed by what it paints (Window, Text, Selected, Highlights,
  Start / Stop, Design canvas, See-through layers, PiLight word mark), each with
  a color picker and a box you can type any CSS color into;
- see-through colors have a slider for how solid they are;
- **Light / Dark** says which way text boxes, scroll bars and menus are drawn;
- **Start again from…** replaces every color with a built-in theme's.

The whole window changes as you pick colors. **Save theme** writes it to your
themes folder and switches to it; **Cancel** (or Esc) puts things back. Editing a
built-in theme saves your own copy, so the built-in one never changes. Your own
themes have a **Delete** button.

The rest of this page is for anyone who'd rather edit theme files directly, or
wants to share them.

## Editing a theme file in three steps

1. In **Preferences ▸ General ▸ Themes**, choose the theme closest to what you want and
   press **Make an editable copy**. PiLight writes it to your themes folder as
   `<name> (my copy).json`, shows the folder, and switches to the copy.
2. Open the file in any text editor and change the colors (the table below says
   what each one paints). Save it.
3. Back in Preferences, press **Reload**. Your changes appear straight away.

Any `.json` file in the themes folder shows up under **Your themes**. Share a
theme by sending someone the file.

### Where the themes folder is

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/com.stevemakeseverything.pilight/themes` |
| Windows | `%APPDATA%\com.stevemakeseverything.pilight\themes` |
| Linux | `~/.local/share/com.stevemakeseverything.pilight/themes` |

**Themes folder** in Preferences opens it for you.

## The file

```json
{
  "name": "Workshop Orange",
  "base": "pilight-dark",
  "dark": true,
  "colors": {
    "sel": "#c75b12",
    "sel-line": "#e57a2e",
    "accent": "#ff9b54"
  }
}
```

- **name**: what the theme is called in the list. If it's missing, the file name is used.
- **base**: a built-in theme to start from: `pilight`, `pilight-dark`, `midnight`,
  `high-contrast`, or one of the others by its id (`moss`, `moss-dark`, `laser-orange`, `denim-apron-dark`…). Any color you leave out comes from it, so a theme can be
  just a few lines like the one above. If `base` is missing, `pilight` is used
  (or `pilight-dark` when `"dark": true`).
- **dark**: `true` for a dark theme. It tells text boxes, scroll bars and menus
  which way to draw. If it's missing, the base theme's setting is used.
- **colors**: the colors to change. Names may be written with or without the
  leading `--`.
- **icons** (optional): the name of an icon set (a folder in your icons
  folder, see below). Choosing the theme in Preferences switches to it too, if
  it's there.

Colors can be anything CSS understands: `#rgb`, `#rrggbb`, `#rrggbbaa`,
`rgb(…)`, `rgba(…)`, `hsl(…)` or a color name such as `white`. Use a
see-through color (`rgba(…)`) for `overlay`, `shadow` and `scrim`.

If a file has a mistake (bad JSON, an unknown color name, or a value that isn't
a color), PiLight leaves it out and says what's wrong in Preferences ▸
General ▸ Themes, so you can fix it and press Reload.

## Every color

The value column is the default theme, Slate.

| Name | What it paints | PiLight |
|---|---|---|
| `bg` | Window background, and the inside of text boxes and fields | `#eef1f2` |
| `panel` | Toolbars, side panels, dialogs and pop-ups | `#ffffff` |
| `panel-2` | Raised controls on panels: buttons, the open tab, hovered rows | `#e9edef` |
| `line` | Borders and dividers | `#d3d9dc` |
| `inset` | Recessed wells: the layer list, layer settings, console, dialog bodies | `#f5f7f8` |
| `well` | Picture areas inside dialogs (box maker preview, camera view) | `#e4e9eb` |
| `text` | Main text | `#1c2226` |
| `muted` | Secondary text, labels and hints | `#637078` |
| `accent` | Focus rings, hovered borders, links and highlights | `#46636f` |
| `accent-2` | Second highlight: warnings, changed values, machine origin | `#b98a10` |
| `laser` | Laser-on color in previews | `#e0621c` |
| `go` | Success and Start: borders, ticks, connected dot | `#2e9b4f` |
| `go-bg` | Fill of the Start button and done steps | `#2e9b4f` |
| `danger` | Errors and Stop: borders and text | `#cf3f3f` |
| `danger-bg` | Fill of Stop / Delete buttons and error messages | `#cf3f3f` |
| `on-strong` | Text on the go-bg and danger-bg fills | `#ffffff` |
| `star` | Favorite-material stars | `#e0ad20` |
| `air` | Air assist on, in the layer list (kept apart from the green output dot) | `#2a86c8` |
| `sel` | Fill of selected things: the current tool, toolbar toggles, primary buttons | `#637c87` |
| `sel-line` | Border of selected things | `#4f6873` |
| `sel-text` | Text and icons on the sel fill | `#ffffff` |
| `canvas-bg` | Around the work area on the design canvas | `#e3e8ea` |
| `bed` | The work area itself | `#ffffff` |
| `grid` | Minor grid lines | `#edf0f2` |
| `grid-major` | Major grid lines and the work-area border | `#d5dce0` |
| `canvas-ink` | Strong marks on the canvas (selected nodes) | `#1c2226` |
| `overlay` | See-through panels over the canvas (coordinates, virtual laser help); use rgba() | `rgba(255, 255, 255, 0.92)` |
| `shadow` | Drop shadows under pop-ups and dialogs; use rgba() | `rgba(28, 40, 48, 0.2)` |
| `scrim` | Dimming behind a dialog; use rgba() | `rgba(28, 40, 48, 0.35)` |
| `console-text` | Replies from the machine in the console | `#33414a` |
| `brand-pi` | The “Pi” of the PiLight word mark (the app icon's blue in every built-in theme; `#6a9fe8` in dark ones) | `#1f4f99` |
| `brand-light` | The “Light” of the PiLight word mark | `#ffd97d` |
| `brand-outline` | Outline round “Light”: a width and color such as 0.7px #000, or 0 transparent | `0.7px #1c2226` |

The open laser tab and the ruler numbers sit on `canvas-bg`. They use your
`text`, `muted` and `accent`; where one of those can't be read on it, PiLight
uses white or near-black there instead, so a dark surround works with light
panels.

## Icon sets

Icons are chosen apart from colors, in **Preferences ▸ General ▸ Icons**, so
any set goes with any theme. A theme file can still suggest one (`"icons"`,
above).

An icon set is a folder in the **icons folder** (next to the themes folder:
`…/com.stevemakeseverything.pilight/icons`). The folder's name is the set's
name, and each icon is an SVG file named by the icon's id, such as
`file.save.svg` or `layer.air.svg`. **Customize icons…** lists every id. A set
can hold as few icons as you like: the rest stay PiLight's own.

- **Start from a copy.** In Customize Icons, **Make editable copy** writes
  every icon as drawn now into a new set, with the right file names, sizes and
  line widths. Edit the files, then press **Reload**.
- **Colors.** `currentColor` draws in the theme's text color, so the icon
  follows light and dark themes (and the native menus' light or dark look).
  Any other color is drawn as it is.
- **Size.** Icons are drawn from their `viewBox` (or `width` and `height`),
  fitted into a square: 24 × 24 suits most; PiLight's layer buttons are drawn
  in 16 × 16.
- **What's kept out.** Scripts, links, outside pictures and fonts, and
  animations are taken out when a set is read. Pictures inside the file
  (`data:` PNG or JPEG) are kept. Each icon's ids and class names are made its
  own, so one icon's styles can't change another's.
- **Line weight** (Thin, Regular, Bold) applies to PiLight's own icons only:
  the ones a set leaves out.

If a file can't be read, Preferences ▸ General ▸ Icons says which one, and
PiLight's own icon is used for it.

## Tips

- **Start from a copy.** Editing a few colors of a built-in theme is quicker
  than writing a whole theme, and anything you don't change stays consistent.
- **Check contrast.** `text` on `panel`, and `sel-text` on `sel`, should be easy
  to read. Aim for a contrast ratio of at least 4.5 : 1.
- **Keep the canvas calm.** The design canvas shows your layers in their own
  colors, so a quiet `bed` and `grid` (close to each other in brightness)
  keeps the artwork easy to see.
- **The word mark.** `brand-pi` and `brand-light` color the PiLight name beside
  the logo. On a light toolbar, keep the thin `brand-outline` so the gold
  "Light" still stands out, as it does in the logo.
- Colors that mean something on the machine itself, such as the 3D
  virtual laser's materials and the laser beam, stay the same in every theme.
