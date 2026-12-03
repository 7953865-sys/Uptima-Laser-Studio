# Making a PiLight theme

PiLight's colours come from a **theme**. Four are built in:

| Theme | Look |
|---|---|
| **PiLight** (default) | White and light grey, with the logo's slate green for selections and its gold for highlights |
| **PiLight Dark** | Black and charcoal, with the same green and gold |
| **Midnight Blue** | The original dark blue look |
| **High Contrast** | Black on white, strong borders, for bright rooms and tired eyes |

**Match the system** uses PiLight in light mode and PiLight Dark in dark mode,
and switches when your computer does.

Pick one in **PiLight ▸ Preferences… ▸ Appearance**. The window changes as you
choose; **Cancel** puts the old theme back, **OK** keeps the new one.

## The theme editor (no files needed)

In **Preferences ▸ Appearance**, choose a theme and press **Edit colours…**.
The theme editor opens at the side of the window:

- every colour is listed by what it paints (Window, Text, Selected, Highlights,
  Start / Stop, Design canvas, See-through layers, PiLight word mark), each with
  a colour picker and a box you can type any CSS colour into;
- see-through colours have a slider for how solid they are;
- **Light / Dark** says which way text boxes, scroll bars and menus are drawn;
- **Start again from…** replaces every colour with a built-in theme's.

The whole window changes as you pick colours. **Save theme** writes it to your
themes folder and switches to it; **Cancel** (or Esc) puts things back. Editing a
built-in theme saves your own copy, so the built-in one never changes. Your own
themes have a **Delete** button.

The rest of this page is for anyone who'd rather edit theme files directly, or
wants to share them.

## Editing a theme file in three steps

1. In **Preferences ▸ Appearance**, choose the theme closest to what you want and
   press **Make an editable copy**. PiLight writes it to your themes folder as
   `<name> (my copy).json`, shows the folder, and switches to the copy.
2. Open the file in any text editor and change the colours (the table below says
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
- **base**: a built-in theme to start from: `pilight`, `pilight-dark`, `midnight` or
  `high-contrast`. Any colour you leave out comes from it, so a theme can be
  just a few lines like the one above. If `base` is missing, `pilight` is used
  (or `pilight-dark` when `"dark": true`).
- **dark**: `true` for a dark theme. It tells text boxes, scroll bars and menus
  which way to draw. If it's missing, the base theme's setting is used.
- **colors**: the colours to change. Names may be written with or without the
  leading `--`.

Colours can be anything CSS understands: `#rgb`, `#rrggbb`, `#rrggbbaa`,
`rgb(…)`, `rgba(…)`, `hsl(…)` or a colour name such as `white`. Use a
see-through colour (`rgba(…)`) for `overlay`, `shadow` and `scrim`.

If a file has a mistake (bad JSON, an unknown colour name, or a value that isn't
a colour), PiLight leaves it out and says what's wrong in Preferences ▸
Appearance, so you can fix it and press Reload.

## Every colour

The value column is the default PiLight theme.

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
| `laser` | Laser-on colour in previews | `#e0621c` |
| `go` | Success and Start: borders, ticks, connected dot | `#2e9b4f` |
| `go-bg` | Fill of the Start button and done steps | `#2e9b4f` |
| `danger` | Errors and Stop: borders and text | `#cf3f3f` |
| `danger-bg` | Fill of Stop / Delete buttons and error messages | `#cf3f3f` |
| `on-strong` | Text on the go-bg and danger-bg fills | `#ffffff` |
| `star` | Favourite-material stars | `#e0ad20` |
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
| `brand-pi` | The “Pi” of the PiLight word mark | `#637c87` |
| `brand-light` | The “Light” of the PiLight word mark | `#ffd97d` |
| `brand-outline` | Outline round “Light”: a width and colour such as 0.7px #000, or 0 transparent | `0.7px #1c2226` |

## Tips

- **Start from a copy.** Editing a few colours of a built-in theme is quicker
  than writing a whole theme, and anything you don't change stays consistent.
- **Check contrast.** `text` on `panel`, and `sel-text` on `sel`, should be easy
  to read. Aim for a contrast ratio of at least 4.5 : 1.
- **Keep the canvas calm.** The design canvas shows your layers in their own
  colours, so a quiet `bed` and `grid` (close to each other in brightness)
  keeps the artwork easy to see.
- **The word mark.** `brand-pi` and `brand-light` colour the PiLight name beside
  the logo. On a light toolbar, keep the thin `brand-outline` so the gold
  "Light" still stands out, as it does in the logo.
- Colours that mean something on the machine itself, such as the 3D
  virtual laser's materials and the laser beam, stay the same in every theme.
