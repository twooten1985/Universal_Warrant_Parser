# Universal Warrant Return Parser 5.3.0-beta.26

## Highlights

- Saving a large Google return works. The file list is sent to the app's server in batches and swapped in all at once, so no single request has to hold every file row. If a save fails, the window shows the reason and the error log records it.
- Google export folders and entries without a file extension (names ending in _001, _001.001, or a zip saved without .zip) are read file by file. A zip without .zip is opened like any other zip.
- The PDF report is the styled report: the header table, summary with the type chart, colored section headers and category bars, tables, tag chips, notes, JPEG thumbnails, and clickable links. It follows the same Exhibits only, redaction, and section choices as the HTML report.
- Opening a Google photo or video now shows a Google details panel built from its matching JSON file (the media file name plus .json). It gives plain-language facts: when it was captured and uploaded to Google, the device and app, whether it was a camera shot or screen recording, the upload IP, location (or "No location in metadata"), and whether it was deleted, trashed, archived or favorited, with a Deleted tag and date. Every recorded time and the full JSON are in collapsed sections. Times show in the case time zone, UTC and the device's own offset.
- When a photo or video has no capture time or location of its own, the time and location from its JSON file are used on the timeline, the map and in the HTML and PDF reports, marked "Google sidecar JSON".
- A JSON file is matched only when it is named exactly like the media file plus .json in the same folder. Renamed or shortened JSON files, and media with no JSON, are listed under Unpaired sidecars instead of being guessed.
- The HTML and PDF reports draw a location map with land, borders, state and county lines, numbered markers, a scale bar, and a north arrow. The map is drawn from boundaries packaged with the app (Natural Earth and US Census, public domain). It needs no network connection and is never blank when there are coordinates.

## Fixes

- Saving no longer fails with a plain "Save failed" when the file list is very large. The server now logs every failed request with its reason.
- Hashing no longer answers "not found" for a folder. Folders are skipped and listed; missing files are marked missing without an error.
- Charts are given a fixed size, so the chart size warning is gone and they draw at the right size.
- File names containing characters Windows does not allow (such as : in some iCloud names) are saved with those characters replaced. This applies to the media cache, the zip workspace, and the Apple iCloud extractors.
- Very long location lists are no longer sent with each report request; the server rebuilds them from the saved case.

## Still included

- Apple iCloud, including the import wizard
- Snapchat
- Google categories
- Dropbox
- Tags, including Tagged only
- Portable export

## Caution

- The reports and returns used to test this build are synthetic. They are not case data.
- This build is unsigned. Windows may warn before it runs.

<!-- PACKAGES -->
