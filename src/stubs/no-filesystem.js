"use strict";
// OSS uploads Buffers and downloads into memory. Never open local paths, even
// if a caller accidentally selects an SDK file overload. pump and destroy use
// the stream constructors for instanceof checks on ordinary network streams.
function unsupported() {
	throw new Error("Local file access is unavailable in the OSS client");
}

module.exports = Object.freeze({
	ReadStream: unsupported,
	WriteStream: unsupported,
	createReadStream: unsupported,
	createWriteStream: unsupported,
	statSync: unsupported,
	stat: unsupported,
	exists: unsupported,
	unlink: unsupported,
});
