// Bundled into vendor/hve-vendor.js (IIFE) by `npm run vendor`. The bundle is
// committed so the extension loads unpacked with no toolchain.
import * as dax from "dom-accessibility-api";
import { finder } from "@medv/finder";

globalThis.HveVendor = {
  computeAccessibleName: dax.computeAccessibleName,
  // Present in recent dom-accessibility-api versions; selectors.js falls back
  // to its own implicit-role map when absent.
  getRole: dax.getRole,
  finder,
};
