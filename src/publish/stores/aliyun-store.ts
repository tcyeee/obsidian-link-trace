import OSS from "ali-oss";
import type { ShareOnlineSettings } from "../../ui/settings";
import type { BlobStore, PutOptions } from "../storage";

/** BlobStore backed by Alibaba Cloud OSS via the ali-oss SDK. */
export class AliyunStore implements BlobStore {
	readonly apiBase: string;
	readonly prefix: string;
	readonly isConfigured: boolean;
	private readonly bucket: string;
	private readonly origin: string;
	private readonly client: OSS | null;

	constructor(settings: ShareOnlineSettings) {
		const { ossRegion, ossBucket, ossAccessKeyId, ossAccessKeySecret, ossPrefix, ossDomain } = settings;
		this.bucket = ossBucket;
		this.prefix = (ossPrefix || "notes").replace(/\/$/, "");
		this.isConfigured = !!(ossRegion && ossBucket && ossAccessKeyId && ossAccessKeySecret);
		this.apiBase = `https://${ossBucket}.${ossRegion}.aliyuncs.com`;
		this.origin = (ossDomain || this.apiBase).replace(/\/$/, "");
		this.client = this.isConfigured
			? new OSS({
					region: ossRegion,
					accessKeyId: ossAccessKeyId,
					accessKeySecret: ossAccessKeySecret,
					bucket: ossBucket,
					authorizationV4: true,
					// ali-oss defaults to plain HTTP; binary PUTs over HTTP are prone to
					// mid-path ECONNRESET (e.g. DPI middleboxes resetting unencrypted
					// uploads) that HTTPS avoids.
					secure: true,
			  })
			: null;
	}

	private c(): OSS {
		if (!this.client) throw new Error("OSS 未配置");
		return this.client;
	}

	// The SDK's putBucketLogging always logs into the source bucket, and its
	// getter drops TargetBucket. Use its signed request path for both instead.
	async loggingXml(body?: string): Promise<string> {
		const { data } = await this.c().request({
			bucket: this.bucket, subres: "logging", successStatuses: [200],
			...(body === undefined ? { method: "GET" } : { method: "PUT", content: body, mime: "application/xml" }),
		});
		return body === undefined ? data.toString("utf8") : "";
	}

	async bucketAccess() {
		const { acl, owner } = await this.c().getBucketACL(this.bucket);
		return { owner: owner.id, private: acl === "private" };
	}

	async listLogs(prefix: string, marker: string) {
		const result = await this.c().list({ prefix, ...(marker ? { marker } : {}), "max-keys": 1000 }, {});
		const files = (result.objects ?? []).map(({ name: key, size, etag }) => ({ key, size, etag }));
		return { files, next: result.isTruncated ? result.nextMarker || files[files.length - 1]?.key : undefined };
	}

	async readLog(key: string) {
		return (await this.c().get(key)).content;
	}

	async put(key: string, body: Buffer, opts: PutOptions): Promise<void> {
		// ali-oss treats string bodies as filesystem paths. Only upload in-memory bytes.
		if (!Buffer.isBuffer(body)) throw new TypeError("OSS uploads require a Buffer");
		const headers: Record<string, string> = { "Cache-Control": opts.cacheControl };
		if (opts.contentEncoding) headers["Content-Encoding"] = opts.contentEncoding;
		await this.c().put(key, body, { mime: opts.mime, headers });
	}

	async head(key: string): Promise<boolean> {
		try {
			await this.c().head(key);
			return true;
		} catch {
			return false;
		}
	}

	async listObjects(
		prefix: string,
		delimiter?: string
	): Promise<{ keys: string[]; commonPrefixes: string[] }> {
		const keys: string[] = [];
		const commonPrefixes: string[] = [];
		let marker: string | undefined;
		do {
			// Only include defined params: ali-oss V4 signing omits `undefined` query
			// keys from the signature, but `url.format` still emits them as `key=`,
			// which yields SignatureDoesNotMatch.
			const query: Record<string, string | number> = { prefix, "max-keys": 1000 };
			if (delimiter) query.delimiter = delimiter;
			if (marker) query.marker = marker;
			const res = await this.c().list(query, {});
			for (const o of res.objects ?? []) keys.push(o.name);
			for (const p of res.prefixes ?? []) commonPrefixes.push(p);
			marker = res.nextMarker;
			if (!res.isTruncated) break;
		} while (marker);
		return { keys, commonPrefixes };
	}

	async delete(key: string): Promise<void> {
		await this.c().delete(key);
	}

	async deleteMany(keys: string[]): Promise<void> {
		if (keys.length) await this.c().deleteMulti(keys, { quiet: true });
	}

	publicUrl(key: string): string {
		return `${this.origin}/${key}`;
	}
}
