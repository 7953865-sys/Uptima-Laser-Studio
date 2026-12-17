// Which USB serial port a serial laser is on. The chip and driver don't matter to PiLight (CH340/CH341,
// CH343/CH9102, CP210x, FTDI, a board's own USB), but on macOS the port's name does change with the driver:
// the same CH340 is `cu.usbserial-1410` with Apple's driver and `cu.wchusbserial1410` with WCH's. The part after
// the driver's prefix (the USB socket, or an FTDI adapter's serial number) stays put, so a saved port is found again
// under its new name. Mirrors `laserlink::serialports::socket`.

export type Port = { name: string; desc: string; vid?: number | null; pid?: number | null };

export function socketOf(name: string): string | null {
  const base = (name.split("/").pop() ?? name).replace(/^(cu|tty)\./, "");
  const m = /^(?:wchusbserial|usbserial|usbmodem)-?(.+)$/.exec(base);
  return m ? m[1] : null;
}

/** The port to use: the saved one if it's there, else the same socket under another driver's name, else the
 *  first USB serial port (built-in ports, which have no `desc`, are never a laser). `renamed` when the saved
 *  port came back under a new name. */
export function pickSerialPort(saved: string, ports: Port[]): { port: Port; renamed?: boolean } | null {
  const usb = ports.filter((p) => p.desc);
  const same = usb.find((p) => p.name === saved);
  if (same) return { port: same };
  const sock = saved ? socketOf(saved) : null;
  const moved = sock ? usb.find((p) => socketOf(p.name) === sock) : undefined;
  if (moved) return { port: moved, renamed: true };
  return usb[0] ? { port: usb[0] } : null;
}
