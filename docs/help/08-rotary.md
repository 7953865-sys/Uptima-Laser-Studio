# Engraving round things (rotary)

A rotary is an attachment that turns a round object under the laser, so you can engrave all the way round tumblers,
glasses, bottles, pens and rolling pins. The laser burns along the top of the object while the rotary turns it, and
the design's height wraps round the object.

PiLight works with rotaries on gantry lasers (diode and CO2 lasers whose head moves on rails) and on galvo lasers
with a JCZ (EZCAD) or BSL card. Sizes on this page are in mm; you can switch to inches in **Preferences**.

> **Warning:** A rotary job still needs you there. Wear eye protection made for your laser, keep a fire extinguisher
> close, and never leave the laser running. Check the object can't roll off or slip, and that nothing (cables, tape,
> the chuck's jaws) can hit the head or the lens as it turns.

## Roller or chuck

There are two kinds of rotary, and PiLight needs to know which one you have.

- **Roller:** the object rests on two pairs of rollers, and a motor turns one pair. Good for smooth, straight things
  like tumblers and glasses. The object turns the opposite way to the rollers, and how far it turns depends on the
  roller's size, not the object's.
- **Chuck:** jaws grip the object (often at one end, with a support at the other) and turn it directly. Good for
  things that are tapered, oddly shaped or would slip on rollers, such as wine glasses with stems or handles.

Many people own both. They are often geared differently, so PiLight keeps a separate steps-per-rotation number for
each (see [Steps per rotation](#steps-per-rotation)).

## Turning the rotary on

1. Open the Rotary pane with **View ▸ Rotary**.
2. Switch **On** in the pane's header. The fields appear.
3. Pick your rotary's **Type**: **Roller** or **Chuck**.
4. Fill in the fields below, then check the direction and the scale before your first real job.

While the rotary is on, every job on that laser is a rotary job. Switch it off again when you go back to flat work.

<!-- screenshot: the Rotary pane switched on, on a gantry laser, with Roller picked -->

> **Note:** PiLight can't turn a rotary on every laser yet: not on some galvo cards, the newer xTool network models, or
> Aliencell lasers on Wi-Fi (use USB for those). The Rotary pane says so instead of showing the fields, and if the
> rotary is still on, jobs and frames aren't sent until you turn it off.

## The Rotary pane

The pane shows only the fields that matter for your laser and rotary. Settings are kept with the laser, so each of
your lasers remembers its own.

### Object diameter and Object circumference

Measure the object where you'll engrave. A tapered tumbler is wider at the top than the bottom, so measure where the
design will go. Type either the **Object diameter**, or the **Object circumference** (wrap a tape measure or a strip
of paper round the object and measure it). Changing one changes the other.

Under the fields, the pane tells you how much design height fits once round the object. If your design is taller than
that, PiLight warns you when it prepares the job: it would wrap over itself.

### The work area on a rotary

While the rotary is on, the canvas shows the object's surface unrolled flat instead of the bed, the same way whichever
way the object lies on the laser. Down is once round the object (its circumference), even when that's more than the
bed; the **Rotation** arrow at its left points the way the design runs round the object. The dotted bottom edge is
where the surface comes back round to the start, so keep the design above it. Across is along the object: as far as
the laser reaches that way, the longest object it can take.

So the canvas shows the object lying on its side, left to right: text reading across runs along it. For text that goes
round a tumbler standing up, turn the design 90° (**Arrange ▸ Rotate 90°**).

> **Note:** Up to version 0.21.0 the canvas was the other way round, with the circumference across. Turn rotary
> designs saved then by 90° clockwise before you burn them again.

Round the object the position is a guide only: the job starts wherever the object is turned when you press
**Start**. On a gantry laser PiLight keeps the head's travel on the bed, moving the job only if it would run off the
end.

### Roller diameter

Shown for roller rotaries. Measure the driven roller, the one the motor turns and the object rests on. With rollers,
the roller's size sets how far the object turns; the object's size only sets how much fits round it.

### Connected to (gantry lasers)

How the rotary is plugged into your laser's controller:

- **Y port:** the rotary's motor is plugged into the socket the Y motor normally uses. PiLight turns the rotary by
  sending Y moves.
- **A axis:** your controller has its own socket for a fourth axis. PiLight sends the turn as A, in degrees (360 is
  one full turn of the roller or chuck).

### Steps per rotation

**Roller steps per rotation** or **Chuck steps per rotation**, depending on the type you picked. This is how many
motor steps make one full turn of the roller or chuck, including the motor driver's microstepping and any gearing or
belt. You'll find it in the rotary's manual. For example, a 200-step motor at 16 times microstepping with no gearing
takes 3,200 steps.

The roller and chuck numbers are separate: changing one never changes the other. The number belongs to the rotary,
not the laser, so if you move a rotary to another laser or swap rotaries, check it again (and run
[the scale calibration](#calibrating-the-scale)).

Shown on galvo lasers, and on gantry lasers with the rotary on the **Y port**. On an **A axis** your controller
handles the steps itself.

### Y steps per mm (gantry lasers, Y port)

Your controller's own Y setting, `$101` on GRBL. PiLight uses it to work out how many mm of Y travel make one turn.
Leave the controller's setting as it is for flat work; you only tell PiLight what it is.

### The object lies (galvo lasers)

Which way the object lies under the lens: **Left to right** or **Front to back**. The canvas looks the same either
way (the design's height wraps round the object); for **Front to back**, PiLight turns the design to suit when it
prepares the job.

### Split size (galvo lasers)

A galvo burns a rotary design in slices this wide (round the object), one at a time, across the middle of the field, and turns the
object between them (see [How a job runs on a rotary](#how-a-job-runs-on-a-rotary)). The default is 5 mm. A smaller
split follows the curve more closely, so the edges of each slice stay in focus on a thin object, but the job has more
turns and takes longer.

### Reverse direction

Tick it if the design comes out mirrored top to bottom, or (on a galvo) with its pieces in the wrong order. It's for a
rotary that turns the other way round, for example one mounted with its motor on the other side. See
[Checking the direction](#checking-the-direction).

### Test rotation

**Test rotation** turns the chuck or roller one full turn, then back to where it started. Put a pencil or tape mark on the
object first and watch it.

- On a gantry laser, it turns the object once round: the mark should come right round to where it began.
- On a galvo laser, it turns the roller or chuck once round. With a chuck that's one turn of the object. With rollers,
  watch a mark on the roller instead.

If the turn is clearly too short or too long, the steps per rotation (or the sizes) are off. The button works only
while the laser is connected.

### Calibrate the Scale…

Opens **Calibrate Laser…** at its **Rotary** tab, which burns a square round the object for you to measure. See
[Calibrating the scale](#calibrating-the-scale).

## How a job runs on a rotary

You design as usual, on the flat canvas. The design's height runs round the object; its width runs along it.

### On a gantry laser

The head moves along the object (X) as normal. Instead of moving front to back, it stays put, and the rotary turns the
object so the design's height passes under the beam. The design's top edge is where the burn starts on the object.

PiLight sets the speeds so each layer's **Speed** is the speed on the object's surface, and it sends curves as short
straight moves so they keep their shape round the object. At the end of the job the rotary turns back to where the job
started, rather than going to the machine's home position.

On a gantry laser with the rotary on, the **Move** pane gets two **Rotary** buttons (▲ and ▼). They turn the object by
the step size you've chosen, measured on its surface, so you can bring the right spot under the head.

### On a galvo laser

A galvo can't follow a turning object, so PiLight burns the design in splits:

1. It cuts the design into strips the width of the **Split size**.
2. It burns the first strip flat, across the middle of the field.
3. It turns the object by exactly one strip, then burns the next one in the same place.
4. After the last strip, or if you press **Stop**, it turns the object back to where it began.

The Console shows **Split 2 of 4…** and so on as it goes, and the job's time estimate includes the turns. A full turn
of the roller or chuck takes about a second and a half; a finely geared rotary turns more slowly. If the rotary
doesn't report that it has finished turning, PiLight stops the job and tells you.

Because every split burns across the middle of the field, set the object up so its top sits under the middle of the
field, in focus.

> **Note:** On a galvo, **Frame** traces the whole design flat; it doesn't show the splits.

## Setting up a rotary, step by step

1. Fit the rotary as its manual says, with the laser switched off, and connect its cable (Y port or A axis on a
   gantry, the card's rotary port on a galvo).
2. Put the object on the rotary. On a galvo, lay it under the middle of the field, left to right or front to back. On
   a gantry, lay it along X.
3. Focus the laser on the top of the object.
4. In the Rotary pane, switch **On**, pick the **Type**, and fill in the sizes and steps per rotation. On a gantry, pick
   **Y port** or **A axis**. On a galvo, pick which way **The object lies**.
5. Connect, then press **Test rotation** and watch a mark on the object (or roller).
6. Check the direction with a test letter (next section).
7. Calibrate the scale.

## Checking the direction

A rotary turning the wrong way burns your design mirrored round the object (on a galvo, the strips come out in the
wrong order, so a circle comes out as its pieces swapped round). Check it once on scrap:

1. Wrap the object in masking tape, or use a scrap tube.
2. Put a single capital letter on the canvas, such as an **F**, about 15 mm tall. A letter that isn't the same
   mirrored shows a flip straight away.
3. Burn it at low power.
4. Read it. If it reads correctly, you're set. If it's mirrored (or, on a galvo, in pieces in the wrong
   order), tick **Reverse direction** and burn it again.

## Calibrating the scale

Even with the right numbers from the manual, a belt or gearing can make the rotary turn a little more or less than
expected, so designs come out stretched or squashed round the object. The calibration measures it.

1. In the Rotary pane, press **Calibrate the Scale…** (or use **Tools ▸ Calibrate Laser…** and pick the **Rotary**
   tab). The laser must be connected.
2. PiLight puts a square on a page of its own (20 mm, smaller on a thin object) in the middle of the work area.
3. Check its **Speed** and **Power** (and **Frequency** and **Q-Pulse** on lasers that have them).
4. Put scrap on the rotary (masking tape round the object works), focus on it, and press **Run**.
5. Measure the square round the object, from the middle of one line to the middle of the other. On a galvo, if it came
   out in pieces with gaps, measure from the first piece's edge to the last one's, gaps included.
6. Type it in **Round the object** and press **Save Calibration**.

PiLight corrects the rotary's steps per rotation (for the type in use). On a gantry with a roller rotary on an
**A axis**, it corrects the **Roller diameter** instead. To check the new value, press **Start Over** and burn another
square.

Only the size round the object is measured. The size along it is the laser's own: on a gantry, see
[Scale](10-calibration.md#scale-with-a-ruler); on a galvo, make sure you focused on the object.

More on the dialog in [Calibrating your laser](10-calibration.md#rotary).

> **Note:** A gantry chuck on an **A axis** has no Rotary tab: the controller turns it in degrees, which needs no
> scale.

## Seeing it in the Virtual Laser

**View ▸ Virtual Laser** shows a rotary job on a turning cylinder in 3D. With the rotary on, the scene shows the object on rollers or in a
chuck at the sizes you typed, and it rebuilds when you change them.

- **Instant preview** shows the whole job burned on the cylinder, turned so its middle faces you.
- **Show travel moves** draws the laser-off moves in blue on the cylinder.
- Faint ticks near the ends of the cylinder show it turning.

It's a safe way to check that a design fits round the object and sits where you expect before burning anything.

<!-- screenshot: the Virtual Laser 3D view with a tumbler on rollers and a design burned round it -->

## See also

- [Calibrating your laser](10-calibration.md)
- [Galvo and fiber lasers](09-galvo-lasers.md)
- [Running a job](06-running-jobs.md)
