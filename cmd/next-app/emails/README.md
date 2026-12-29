# Emails

Each Markdown file here is one email to send as a Resend broadcast. Edit it like any document, then preview it from `cmd/next-app`:

```sh
npx tsx scripts/preview-notices.ts
```

## Header

| Field | Meaning |
| --- | --- |
| `subject` | Subject line |
| `preview` | Short text inboxes show after the subject |
| `banner` | `announcement`, `mail` or `rename` (the old and new icons) |
| `label` | Small line above the title |
| `footer` | Why the person is getting this email |
| `sender` | Optional sender name. Defaults to Grid Squirrel |

## Body

- Start with one `# Title`. Use `##` for subheadings.
- Paragraphs, **bold**, *italics*, single-level lists and links work.
- For a button, put a link titled `button` on its own line: `[View my bill](/history "button")`.
- Links use an app path such as `/history`, a full `https://` address or `mailto:`.
- The support address and unsubscribe link are added for you.

Anything else, including HTML, images, tables, placeholders and `TODO`, stops the build with an error.

This repository is public. Never put a person's name, address or other private details in these files. Follow the [voice guide](../../../docs/voice-and-terms.md).

## The reconnect emails

`legacy-trmnl.md` and `legacy-other.md` are one-time notices for accounts retired on December 29, 2026. The first is for those with a paired TRMNL display at the time, the second for the rest. Before sending, deploy the banner, complete the privacy review and test the full return path, including what Tesla's consent screen calls the app. Uploading recipients and sending each need the owner's approval.
