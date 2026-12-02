/**
 * Synthetic Google media sidecars. Every value is made up: example.* names,
 * 203.0.113.x (documentation range) addresses, round synthetic times.
 * Field layout follows the two public formats the parser reads.
 */
const ms = (iso: string) => String(Date.parse(iso));
const us = (iso: string) => `${Date.parse(iso)}000`;
const sec = (iso: string) => String(Math.floor(Date.parse(iso) / 1000));

export const T = {
  capture: '2026-09-14T15:15:00.000Z',
  upload: '2026-09-14T15:16:30.000Z',
  created: '2026-09-14T15:16:31.000Z',
  modified: '2026-09-20T08:00:00.000Z',
  deleted: '2026-10-01T12:00:00.000Z',
  hardDelete: '2026-10-31T12:00:00.000Z',
  takeoutTaken: '2026-08-02T18:45:10.000Z',
};

/** Photos record: deleted screen recording, no location (hasGeoData false). */
export function recordDeletedVideo(): Record<string, unknown> {
  return {
    photoTextFields: { photo: { header: { description: '', localFolderName: 'Screen recordings', title: 'VID_20260914_101500.mp4' } } },
    deletedPhotos: { photo: { deleted: {
      layout: [{ parentId: '1000000000000000001', positionDouble: 1.0 }],
      streamId: ['synthetic-stream-1'],
      label: ['SYNTHETIC_LABEL'],
      tombstoneSourceInfo: { deleteSource: 'USER_ACTION', deleteTimeMs: ms(T.deleted) },
      eligibleForUndelete: true,
    } } },
    photoTimestamps: { photo: {
      header: {
        asyncCreateCompleteTimeMs: ms('2026-09-14T15:17:00.000Z'),
        clientCaptureTimeMs: ms(T.capture),
        creationTime: sec(T.created),
        creationTimeMs: ms(T.created),
        hardDeletionTimeMs: ms(T.hardDelete),
        imageModTimeUs: us(T.modified),
        modTimeUs: us(T.modified),
        originalUploadTimestampMs: ms(T.upload),
        timeStamp: sec(T.capture),
        timeStampInfoList: [
          { source: 'EXIF', uncorrectedTimestamp: sec(T.capture) },
          { source: 'FILE_MODIFIED', uncorrectedTimestamp: sec('2026-09-14T15:14:58.000Z') },
        ],
        timeZoneOffsetSec: '-25200',
      },
      criticalUpdateTimestamp: '2026-10-01T12:00:00.123456Z',
      modTimestamp: '2026-10-01T12:00:00.123456Z',
    } },
    photosIdentifiers: { photo: {
      header: { photoId: '1000000000000000002', streamIdList: ['synthetic-stream-1'], userId: '100000000001' },
      video: {
        video: {
          videoCid: 'synthetic0000001', videoSize: '1234567', validThumbnail: true, videoStatus: 1,
          originalWidth: 720, originalHeight: 1280, originalFormat: 'MP4', duration: '31500',
          audioChannels: 2, audioRate: 48000, videoCodec: 'H264', audioCodec: 'AAC', frameRate: 30.0,
          metadataTimestampSec: sec(T.capture), originalDurationMs: '31500',
          originalMetadata: { hasOzoAudio: false, hasGeoData: false, isHdr: false },
        },
        uploadStreamInfo: [{ transcode: false, mimeType: 'video/mp4' }],
        slowMotionMode: 'SLOW_MOTION_MODE_UNSPECIFIED',
      },
    } },
    photoMetadata: { photo: {
      body: { uploadDeviceInfo: { manufacturer: 'ExampleCo', model: 'Model X1' } },
      header: { exifOrientation: 'ORIENTATION_SYNTHETIC', height: '1280', heritage: 'SYNTHETIC_HERITAGE', numComments: 0, size: '1234567', uploadIpAddress: '203.0.113.44', uploadStatus: 'UPLOAD_COMPLETE', width: '720' },
      mainGridNonVisibility: 'VISIBLE',
      origin: { uploadTime: T.upload },
      appSource: { androidPackageName: 'com.example.recorder' },
      captureInfo: { systemCameraStatus: 'NOT_CAMERA_SYNTHETIC', localScreenCaptureStatus: 'LOCAL_SCREEN_RECORDING' },
      uploadInfo: { backupMethod: 'SYNTHETIC_BACKUP' },
    } },
  };
}

/** Photos record: camera photo, not deleted, with coordinates (hasGeoData true). */
export function recordCameraPhoto(): Record<string, unknown> {
  return {
    photoTextFields: { photo: { header: { localFolderName: 'Camera', title: 'IMG_20260914_101500.jpg' } } },
    photoTimestamps: { photo: { header: {
      clientCaptureTimeMs: ms('2026-09-14T15:30:00.000Z'),
      originalUploadTimestampMs: ms('2026-09-14T15:31:00.000Z'),
      creationTimeMs: ms('2026-09-14T15:31:01.000Z'),
      modTimeUs: us('2026-09-14T15:31:05.000Z'),
      timeZoneOffsetSec: '-25200',
    } } },
    photosIdentifiers: { photo: { video: { video: { originalMetadata: { hasGeoData: true } } } } },
    photoMetadata: { photo: {
      body: { uploadDeviceInfo: { manufacturer: 'ExampleCo', model: 'Model X1' } },
      header: { width: '4000', height: '3000', uploadIpAddress: '203.0.113.45', uploadStatus: 'UPLOAD_COMPLETE' },
      geoData: { latitudeE7: 390997000, longitudeE7: -945786000, altitude: 270 },
      appSource: { androidPackageName: 'com.example.camera' },
      captureInfo: { systemCameraStatus: 'SYSTEM_CAMERA', localScreenCaptureStatus: 'NOT_LOCAL_SCREEN_CAPTURE' },
      uploadInfo: { backupMethod: 'SYNTHETIC_BACKUP' },
    } },
  };
}

/** Takeout layout: geoData is 0,0 (ignored), geoDataExif has the real point. */
export function takeoutFavorite(): Record<string, unknown> {
  return {
    title: 'IMG_0002.jpg',
    description: 'Synthetic description',
    imageViews: '3',
    creationTime: { timestamp: sec('2026-08-02T19:00:00.000Z'), formatted: 'Aug 2, 2026, 7:00:00 PM UTC' },
    photoTakenTime: { timestamp: sec(T.takeoutTaken), formatted: 'Aug 2, 2026, 6:45:10 PM UTC' },
    geoData: { latitude: 0.0, longitude: 0.0, altitude: 0.0, latitudeSpan: 0.0, longitudeSpan: 0.0 },
    geoDataExif: { latitude: 39.0842, longitude: -94.5631, altitude: 250.5, latitudeSpan: 0.0, longitudeSpan: 0.0 },
    people: [{ name: 'Example Person' }],
    url: 'https://photos.example.test/photo/synthetic-0002',
    googlePhotosOrigin: { mobileUpload: { deviceFolder: { localFolderName: 'Camera' }, deviceType: 'ANDROID_PHONE' } },
    appSource: { androidPackageName: 'com.example.camera' },
    favorited: true,
    archived: false,
  };
}

/** Takeout layout: trashed, no coordinates at all (every geo value 0). */
export function takeoutTrashedNoGeo(): Record<string, unknown> {
  return {
    title: 'IMG_0003.jpg',
    creationTime: { timestamp: sec('2026-07-01T10:00:00.000Z') },
    photoTakenTime: { timestamp: sec('2026-07-01T09:59:00.000Z') },
    geoData: { latitude: 0.0, longitude: 0.0, altitude: 0.0 },
    geoDataExif: { latitude: 0.0, longitude: 0.0, altitude: 0.0 },
    googlePhotosOrigin: { webUpload: { computerUpload: {} } },
    trashed: true,
  };
}
