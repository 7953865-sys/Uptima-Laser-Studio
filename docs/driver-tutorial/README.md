# The Acme Beam 300 example

The finished driver from [DRIVER-TUTORIAL.md](../DRIVER-TUTORIAL.md). Acme and its laser are made up. None of this is
built into PiLight.

- `files/`: the four new files, at the paths they have in PiLight.
- `edits.patch`: the edits to PiLight's own files. Made against 0.22.0.

To put it into a copy of PiLight, run this from the repo's top folder:

```bash
git switch -c acme-example
cp -R docs/driver-tutorial/files/. .
git apply --3way docs/driver-tutorial/edits.patch
```
