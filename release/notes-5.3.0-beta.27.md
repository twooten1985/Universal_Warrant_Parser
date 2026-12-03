# Universal Warrant Return Parser 5.3.0-beta.27

## Fixes

- **Capture on the Locations map works.** It used to fail with "Attempting to parse an unsupported color function 'oklch'". The old capture library (html2canvas 1.x) cannot read the modern colors the app's styles use. The desktop app now copies the map's pixels straight from the window. In a browser, or if that fails, the map is rendered with html-to-image, which lets the browser draw the colors. The PNG is still saved, and a message under the map says whether the capture worked.
- **The captured map goes into the report.** The last capture appears at the top of the Locations section in the report preview, the HTML report, the PDF and the tagged-evidence ZIP, with the time it was taken and how many points were shown and tagged. It is kept for the open case and is not saved with the case.
- **Tagged map points are exhibits.** A photo, video, location-file or IP point tagged on the Locations tab now shows on the Exhibits page and in the HTML and PDF reports, numbered with the other exhibits. That includes Exhibits only mode. Each one has its coordinates, where they came from (EXIF GPS, QuickTime, IP geolocation (approximate), and so on), the file and the capture time, and its row in the locations table links to the exhibit. Points tagged in an earlier beta are filled in from the map automatically. IP points tagged in an earlier beta need to be tagged again.
- **Server-built HTML and PDF exports include tag-only exhibits.** iCloud Drive and backup items, Google rows and map points tagged without a parsed record used to be left out of server-built exports. They are now included, the same as on the Exhibits page.
- **Large cases preview.** The report window used to say a case was too large to preview once it had more than 2,500 records or 400 media files. It now previews the first 1,500 records and 300 media items, tagged exhibits first, with a note at the top. Exports still include everything.
- **Dates are no longer looked up as IP addresses.** Values such as `07.01.06.41` (month.day.hour.minute) passed a loose IP check, so the map sent hundreds of `ipinfo.io/07.01.06.41/json` requests that came back 404. IPv4 now has to be four 0–255 numbers with no leading zeros, and IPv6 has to be a valid IPv6 address. This check runs before any lookup, on the map, in the Google IP sweep and IP columns, in Dropbox and Apple iCloud IP fields, and in entity discovery. Each address is looked up only once per session.

## Still included

- Apple iCloud, including the import wizard
- Google sidecar JSON panel, Google save, styled PDF and offline report map from beta.26
- Snapchat
- Google categories
- Dropbox
- Tags, including Tagged only
- Portable export

## Caution

- The reports and returns used to test this build are synthetic. They are not case data.
- This build is unsigned. Windows may warn before it runs.

<!-- PACKAGES -->
