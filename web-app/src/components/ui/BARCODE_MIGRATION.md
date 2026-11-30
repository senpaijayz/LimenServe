# Barcode Migration Guide

LimenServe now centralizes barcode rendering through `BarcodeDisplay.jsx`.

## What Changed

- Default barcode format moved from `CODE39` to `CODE128`.
- New product barcodes encode the part number only. Legacy scans that include the old fixed `0001` suffix are still normalized during lookup.
- Shared size presets are available as `small`, `normal`, and `large`.
- Quiet zones, bar height, contrast, and margins are managed in one component.
- `LargeBarcodeModal.jsx` provides a screen-friendly barcode view for phone-to-screen scanning.

## Replace Existing `react-barcode` Usage

Before:

```jsx
import Barcode from 'react-barcode';

<Barcode
    value={buildProductBarcodeValue(product.sku)}
    format="CODE39"
    width={0.82}
    height={48}
    margin={16}
    displayValue={false}
/>
```

After:

```jsx
import BarcodeDisplay from '../../../components/ui/BarcodeDisplay';

<BarcodeDisplay
    value={buildProductBarcodeValue(product.sku)}
    size="small"
    height={48}
    margin={16}
/>
```

## Updated Local Usages

- `MitsubishiGenuinePartsLabel.jsx` now uses `BarcodeDisplay` and records `data-barcode-format="CODE128"`.
- `POSTerminal.jsx`, catalog product details, inventory cards, and label preview flows expose `LargeBarcodeModal` for screen scanning.

## Recommended Architecture

- Keep barcode value creation in `src/utils/barcode.js`.
- Keep visual rendering in `src/components/ui/BarcodeDisplay.jsx`.
- Use `LargeBarcodeModal.jsx` whenever a barcode is intended to be scanned from a screen.
- Use `CameraScannerModal.jsx` for camera scanning and image upload fallback.

## Camera scanning

- Native `BarcodeDetector` is used only for the formats the browser reports. ZXing-C++ runs in a self-hosted worker on misses, errors, and browsers without native detection. Camera frames and photos are decoded on-device.
- The camera requests up to 1080p as a preference and checks the negotiated track. Focus, exposure, white balance and torch are adjusted only where the camera reports support. Open the scan-area panel to see the actual running resolution.
- Focused and Wide guides map to the video image, excluding blank bars. The worker also checks the full frame and tries local illumination correction on occasional hard frames. Live reads need corroboration before the first product lookup.
- Supported linear types include UPC-A/E, EAN-8/13, Code 128/39/93, Interleaved 2 of 5, Codabar, and GS1-128 when the code starts with a valid AI (01) product GTIN. QR, Data Matrix, PDF417, and Aztec remain available for product identifiers. Code 11, Standard 2 of 5, and MSI Plessey are not supported by the enabled readers; use printed/manual entry.
- A scan cannot create a product. The catalog registers the part number as its primary scan identifier; a manufacturer number with no catalog match still needs manual part-number entry. POS shows the matched part for selection, Inventory opens its details, and Receive Stock adds it to the existing draft for review.
- The local scanner harness and unit tests use generated symbols or simulated video; physical autofocus, torch, and label performance still require testing on the actual Windows webcams and Android cameras.

## When To Use Each Size

- `small`: product cards, dense lists, compact previews.
- `normal`: printable labels, detail panels, receipts.
- `large`: screen-to-camera scanning, customer-facing tablet views, staff handoff screens.
