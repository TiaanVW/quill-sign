# quill-sign

Free, open source document signing that runs entirely in your browser. Released by **CloudTZ**.

Drop in a PDF or image, quill-sign finds the blanks (signature, name, date, address, ...), offers to
fill them from your saved details, and you download the signed result as **PDF, Word (.docx),
PNG or JPG**. No account on anyone's server, no paywall, no upload.

## Why

Signing a form should take ten seconds. Most signing tools make you create an account, upload
your document to their cloud, and then ask for money to download it. quill-sign does none of that.

## Features

- **Smart field detection** – finds signature lines, underscores and labelled blanks
  (`Name:`, `Signature`, `Date`, `ID number`, ...; English and Afrikaans) plus real PDF form
  fields.
- **One-click autofill** – review the detected fields and fill them all from your profile.
- **Signatures** – draw (mouse, touch, pen), type in a script font, or upload a photo of your
  signature (background removed automatically).
- **Local profiles** – optional. A profile stores your signatures and details (name, address,
  ID number, ...) in your browser's IndexedDB, **encrypted with your passphrase** (PBKDF2 +
  AES-GCM). Nothing is sent anywhere. Export an encrypted backup to move it to another device.
- **Export** – PDF (form fields flattened), DOCX, PNG or JPG.
- Drag, resize, undo/redo, keyboard nudging, dark mode.

## Privacy

quill-sign is a static site. There is no backend, no analytics and no network request after the
page loads. Your documents are processed in memory; your profile never leaves your device. A
forgotten passphrase cannot be recovered – that's the point.

## Run it

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/, host it anywhere
```

Pushes to `main` deploy to GitHub Pages via `.github/workflows/pages.yml`.

## Develop

```sh
npm test         # vitest
npm run lint     # eslint + prettier
npm run typecheck
```

| Path           | What                                                    |
| -------------- | ------------------------------------------------------- |
| `src/types.ts` | Shared contracts (all geometry in PDF points, top-left) |
| `src/pdf/`     | Loading PDFs/images with pdf.js, text + line extraction |
| `src/detect/`  | Pure field detection heuristics (keyword table)         |
| `src/editor/`  | Page view, placements, autofill review                  |
| `src/export/`  | PDF stamping with pdf-lib, DOCX/PNG/JPG rasterising     |
| `src/profile/` | Encrypted local profiles, signature pad, details editor |
| `src/main.ts`  | App shell wiring it together                            |

Adding a new detectable field label is a one-line change to the keyword table in
`src/detect/`.

## Disclaimer

quill-sign places an image of your signature on a document. It does not create cryptographic
(PKI) digital signatures. That is fine for the vast majority of everyday forms; check your
local requirements for documents that need an advanced/qualified electronic signature.

## Contributors

- [TiaanVW](https://github.com/TiaanVW)
- [Zeee2000](https://github.com/Zeee2000)

## License

MIT © CloudTZ
