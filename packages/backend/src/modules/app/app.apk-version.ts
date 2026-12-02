import { inflateRawSync } from 'node:zlib';

/**
 * Reads the `versionCode` an APK carries.
 *
 * Why the binary is asked instead of the tag: the build number is what an installed phone compares when the public
 * version has not moved, and it is written nowhere else. A release tag, a constant in this repository or the file
 * name can all name a different build than the bytes that would be served, and announcing the wrong one leaves
 * phones silently unupdated.
 *
 * The reader is deliberately minimal. An APK is a ZIP whose `AndroidManifest.xml` entry is Android's binary XML
 * (AXML), and `android:versionCode` is an attribute of the root `<manifest>` element. Attributes are identified by
 * the `ResourceMap` chunk, which maps a string-pool index to the platform resource id the attribute was compiled
 * from: `0x0101021b` is `versionCode`. The id cannot be renamed or translated, which is why the reader does not
 * decode a single string.
 */

const ZIP_END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP_CENTRAL_ENTRY = 0x02014b50;
const ZIP_COMPRESSION_STORED = 0;
const ZIP_COMPRESSION_DEFLATED = 8;

const RES_XML_TYPE = 0x0003;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_XML_START_ELEMENT_TYPE = 0x0102;

/** `android:versionCode`, as assigned by the platform. */
const ANDROID_VERSION_CODE_RESOURCE_ID = 0x0101021b;

const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

const DEFAULT_HEADER_SIZE = 8;
const END_OF_CENTRAL_DIRECTORY_SIZE = 22;
const MAXIMUM_ZIP_COMMENT = 0xffff;

/** An unset string-pool reference, which is how AXML spells "no value". */
const NO_INDEX = 0xffffffff;

/**
 * The build number inside `apk`, or `null` when the bytes are not an APK or do not carry a usable `versionCode`.
 *
 * It answers rather than throwing because every caller treats "cannot read it" the same way: a preparation that
 * cannot name the build it is about to serve is a preparation that does not happen.
 */
export function readApkVersionCode(apk: Buffer): number | null {
  try {
    const manifest = extractAndroidManifest(apk);
    if (!manifest) return null;
    const versionCode = manifestVersionCode(manifest);
    if (versionCode === null) return null;
    return Number.isSafeInteger(versionCode) && versionCode > 0 ? versionCode : null;
  } catch {
    return null;
  }
}

/** The inflated `AndroidManifest.xml` entry, or `null` when the ZIP does not have one. */
function extractAndroidManifest(apk: Buffer): Buffer | null {
  const end = findEndOfCentralDirectory(apk);
  if (end === null) return null;

  const entryCount = apk.readUInt16LE(end + 10);
  let cursor = apk.readUInt32LE(end + 16);

  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > apk.length || apk.readUInt32LE(cursor) !== ZIP_CENTRAL_ENTRY) return null;

    const method = apk.readUInt16LE(cursor + 10);
    const compressedSize = apk.readUInt32LE(cursor + 20);
    const nameLength = apk.readUInt16LE(cursor + 28);
    const extraLength = apk.readUInt16LE(cursor + 30);
    const commentLength = apk.readUInt16LE(cursor + 32);
    const localHeaderOffset = apk.readUInt32LE(cursor + 42);
    const name = apk.toString('utf8', cursor + 46, cursor + 46 + nameLength);

    if (name === 'AndroidManifest.xml') {
      return readEntryData(apk, localHeaderOffset, compressedSize, method);
    }

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return null;
}

/** The uncompressed bytes of one entry, read through its local header. */
function readEntryData(
  apk: Buffer,
  localHeaderOffset: number,
  compressedSize: number,
  method: number,
): Buffer | null {
  if (localHeaderOffset + 30 > apk.length) return null;

  const nameLength = apk.readUInt16LE(localHeaderOffset + 26);
  const extraLength = apk.readUInt16LE(localHeaderOffset + 28);
  const start = localHeaderOffset + 30 + nameLength + extraLength;
  const end = start + compressedSize;
  if (end > apk.length) return null;

  const data = apk.subarray(start, end);
  if (method === ZIP_COMPRESSION_STORED) return data;
  if (method === ZIP_COMPRESSION_DEFLATED) return inflateRawSync(data);
  return null;
}

/**
 * The offset of the end-of-central-directory record.
 *
 * It is searched from the end because that record is the only entry point a ZIP has: everything else in the
 * archive is reached through the offset it carries. The comment length is checked so an occurrence of the signature
 * inside the archive's own bytes is not mistaken for the record.
 */
function findEndOfCentralDirectory(apk: Buffer): number | null {
  if (apk.length < END_OF_CENTRAL_DIRECTORY_SIZE) return null;

  const lastPossible = apk.length - END_OF_CENTRAL_DIRECTORY_SIZE;
  const firstPossible = Math.max(0, lastPossible - MAXIMUM_ZIP_COMMENT);

  for (let offset = lastPossible; offset >= firstPossible; offset--) {
    if (apk.readUInt32LE(offset) !== ZIP_END_OF_CENTRAL_DIRECTORY) continue;
    const commentLength = apk.readUInt16LE(offset + 20);
    if (offset + END_OF_CENTRAL_DIRECTORY_SIZE + commentLength === apk.length) return offset;
  }

  return null;
}

/** `versionCode` out of the AXML document, or `null` when the root element does not declare it as an integer. */
function manifestVersionCode(xml: Buffer): number | null {
  if (xml.length < DEFAULT_HEADER_SIZE || xml.readUInt16LE(0) !== RES_XML_TYPE) return null;

  let resourceIds: number[] = [];
  let cursor = xml.readUInt16LE(2);

  while (cursor + DEFAULT_HEADER_SIZE <= xml.length) {
    const type = xml.readUInt16LE(cursor);
    const headerSize = xml.readUInt16LE(cursor + 2);
    const size = xml.readUInt32LE(cursor + 4);
    if (size <= 0 || cursor + size > xml.length) return null;

    if (type === RES_XML_RESOURCE_MAP_TYPE) {
      resourceIds = readResourceMap(xml, cursor, size);
    } else if (type === RES_XML_START_ELEMENT_TYPE) {
      // The first element of a manifest is its root, `<manifest>`, so the search ends here either way: a root
      // without `versionCode` is a manifest this reader cannot vouch for.
      return readVersionCodeAttribute(xml, cursor, headerSize, resourceIds);
    }

    cursor += size;
  }

  return null;
}

function readResourceMap(xml: Buffer, cursor: number, size: number): number[] {
  const resourceIds: number[] = [];
  for (let offset = cursor + DEFAULT_HEADER_SIZE; offset + 4 <= cursor + size; offset += 4) {
    resourceIds.push(xml.readUInt32LE(offset));
  }
  return resourceIds;
}

/**
 * The integer carried by the root element's `versionCode` attribute.
 *
 * `headerSize` is the size of the element node header (16 in every AXML this project ships) and `attributeStart` is
 * measured from the end of that header, not from the start of the chunk: reading it from the chunk is the mistake
 * that turns every attribute index one word off.
 */
function readVersionCodeAttribute(
  xml: Buffer,
  elementOffset: number,
  headerSize: number,
  resourceIds: number[],
): number | null {
  const attributeStart = xml.readUInt16LE(elementOffset + 24);
  const attributeSize = xml.readUInt16LE(elementOffset + 26);
  const attributeCount = xml.readUInt16LE(elementOffset + 28);
  if (attributeSize < 20) return null;

  const base = elementOffset + headerSize + attributeStart;

  for (let index = 0; index < attributeCount; index++) {
    const attribute = base + index * attributeSize;
    if (attribute + 20 > xml.length) return null;

    const nameIndex = xml.readUInt32LE(attribute + 4);
    if (nameIndex === NO_INDEX) continue;
    if (resourceIds[nameIndex] !== ANDROID_VERSION_CODE_RESOURCE_ID) continue;

    const dataType = xml.readUInt8(attribute + 15);
    if (dataType !== TYPE_INT_DEC && dataType !== TYPE_INT_HEX) return null;
    return xml.readUInt32LE(attribute + 16);
  }

  return null;
}
