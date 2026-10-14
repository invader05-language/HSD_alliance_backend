import hashlib
import os
import re
import socket
import struct
import tempfile
import uuid
from datetime import datetime, timezone
from email.utils import format_datetime
from io import BytesIO
from urllib.parse import urlsplit, urlunsplit

import boto3
from botocore.client import Config
from fastapi import Depends, FastAPI, Header, HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field
from starlette.responses import StreamingResponse


BRIDGE_TOKEN = os.environ["OBJECT_STORAGE_BRIDGE_TOKEN"]
BUCKET = os.environ["OBJECT_STORAGE_BUCKET"]
REGION = os.getenv("OBJECT_STORAGE_REGION", "us-east-1")
INTERNAL_ENDPOINT = os.environ["OBJECT_STORAGE_ENDPOINT"]
def validate_public_endpoint(endpoint: str, require_https: bool = False) -> str:
    parsed = urlsplit(endpoint)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("OBJECT_STORAGE_PUBLIC_ENDPOINT must be a valid public origin")
    if parsed.path not in ("", "/"):
        raise ValueError("Set proxy prefix separately from the signing origin")
    if require_https and parsed.scheme != "https":
        raise ValueError("Production browser uploads require HTTPS")
    return endpoint.rstrip("/")


PUBLIC_ENDPOINT = validate_public_endpoint(os.environ["OBJECT_STORAGE_PUBLIC_ENDPOINT"], os.getenv("OBJECT_STORAGE_REQUIRE_HTTPS", "false").lower() == "true")
PUBLIC_PATH_PREFIX = os.getenv("OBJECT_STORAGE_PUBLIC_PATH_PREFIX", "").rstrip("/")
CLAMAV_HOST = os.getenv("CLAMAV_HOST", "clamav")
CLAMAV_PORT = int(os.getenv("CLAMAV_PORT", "3310"))
MAX_MEDIA_BYTES = 200 * 1024 * 1024
STREAM_CHUNK_BYTES = 64 * 1024
THUMBNAIL_MAX_EDGE = 960
THUMBNAIL_QUALITY = 82


def s3(endpoint: str):
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=REGION,
        aws_access_key_id=os.environ["OBJECT_STORAGE_ACCESS_KEY"],
        aws_secret_access_key=os.environ["OBJECT_STORAGE_SECRET_KEY"],
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


internal_s3 = s3(INTERNAL_ENDPOINT)
public_signer = s3(PUBLIC_ENDPOINT)
app = FastAPI(title="HSD private media bridge", docs_url=None, redoc_url=None)


def authorized(authorization: str | None = Header(default=None)):
    if authorization != f"Bearer {BRIDGE_TOKEN}":
        raise HTTPException(status_code=401, detail="unauthorized")


def clean_name(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", value)[-120:] or "upload.bin"


def detected_mime(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if len(data) >= 12 and data[4:8] == b"ftyp":
        return "video/mp4"
    if data.startswith(b"\x1aE\xdf\xa3"):
        return "video/webm"
    return "application/octet-stream"


def generate_image_thumbnail(staged, mime_type: str):
    """Create a bounded server-side thumbnail without loading the source bytes into memory."""
    try:
        staged.seek(0)
        with Image.open(staged) as opened:
            image = ImageOps.exif_transpose(opened)
            image.thumbnail((THUMBNAIL_MAX_EDGE, THUMBNAIL_MAX_EDGE), Image.Resampling.LANCZOS)
            output = BytesIO()
            if mime_type == "image/png":
                save_format = "PNG"
                converted = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                converted.save(output, format=save_format, optimize=True)
            elif mime_type == "image/webp":
                save_format = "WEBP"
                converted = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                converted.save(output, format=save_format, quality=THUMBNAIL_QUALITY, method=6)
            else:
                save_format = "JPEG"
                converted = image.convert("RGB")
                converted.save(output, format=save_format, quality=THUMBNAIL_QUALITY, optimize=True, progressive=True)
            output.seek(0)
            return output
    except (UnidentifiedImageError, OSError, ValueError) as error:
        raise HTTPException(status_code=422, detail={
            "code": "IMAGE_THUMBNAIL_FAILED",
            "message": "image thumbnail generation failed",
        }) from error


def bridge_error(status: int, code: str, message: str):
    raise HTTPException(status_code=status, detail={"code": code, "message": message})


def externalize_presigned_url(url: str) -> str:
    """Add the reverse-proxy prefix after signing so MinIO sees the signed path."""
    if not PUBLIC_PATH_PREFIX:
        return url
    parsed = urlsplit(url)
    prefix = PUBLIC_PATH_PREFIX
    path = parsed.path or "/"
    if path == prefix or path.startswith(f"{prefix}/"):
        return url
    return urlunsplit(parsed._replace(path=f"{prefix}{path}"))


def ingest_and_scan(body, output, expected_byte_size: int, maximum_byte_size: int,
                    expected_checksum: str) -> tuple[int, str, bytes]:
    total = 0
    digest = hashlib.sha256()
    sample = bytearray()
    try:
        with socket.create_connection((CLAMAV_HOST, CLAMAV_PORT), timeout=10) as connection:
            connection.sendall(b"zINSTREAM\0")
            while True:
                chunk = body.read(STREAM_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > maximum_byte_size or total > expected_byte_size:
                    bridge_error(413, "UPLOAD_SIZE_LIMIT_EXCEEDED", "object exceeds the permitted size")
                if len(sample) < 32:
                    sample.extend(chunk[:32 - len(sample)])
                digest.update(chunk)
                output.write(chunk)
                connection.sendall(struct.pack(">I", len(chunk)))
                connection.sendall(chunk)
            connection.sendall(struct.pack(">I", 0))
            result = connection.recv(4096)
        if b" OK" not in result:
            raise RuntimeError("scanner rejected media")
        checksum = digest.hexdigest()
        if total != expected_byte_size or checksum.lower() != expected_checksum.lower():
            bridge_error(422, "UPLOAD_CHECKSUM_MISMATCH", "object length or checksum does not match")
        return total, checksum, bytes(sample)
    except (OSError, RuntimeError) as error:
        raise HTTPException(status_code=503, detail="media scanner unavailable or rejected media") from error
    finally:
        body.close()


class MultipartIntent(BaseModel):
    privateOnly: bool = False
    centerId: uuid.UUID
    fileName: str
    mimeType: str
    byteSize: int = Field(gt=0)
    checksumSha256: str
    expiresAt: datetime


class MultipartCompletion(BaseModel):
    storageUploadId: str
    objectKey: str
    parts: list[dict]
    expectedByteSize: int = Field(gt=0, le=MAX_MEDIA_BYTES)
    expectedChecksumSha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    expectedMimeType: str
    maximumByteSize: int = Field(gt=0, le=MAX_MEDIA_BYTES)
    privateOnly: bool = False


class ReadRequest(BaseModel):
    objectKey: str
    ttlSeconds: int = 60


@app.get("/health/live")
def live():
    return {"status": "ok"}


@app.get("/health/scan")
def scanner_health():
    try:
        with socket.create_connection((CLAMAV_HOST, CLAMAV_PORT), timeout=2):
            return {"status": "ok"}
    except OSError as error:
        raise HTTPException(status_code=503, detail="scanner unavailable") from error


@app.post("/multipart-intents", dependencies=[Depends(authorized)])
def multipart_intent(input: MultipartIntent):
    prefix = "private/group-codes" if input.privateOnly else "private"
    object_key = f"{prefix}/{input.centerId}/{uuid.uuid4()}/{clean_name(input.fileName)}"
    params = {
        "Bucket": BUCKET,
        "Key": object_key,
        "ContentType": input.mimeType,
        "Metadata": {"sha256": input.checksumSha256},
    }
    ttl = max(1, min(3600, int((input.expiresAt.replace(tzinfo=None) - datetime.utcnow()).total_seconds())))
    return {
        "storageUploadId": str(uuid.uuid4()),
        "objectKey": object_key,
        "uploadUrl": externalize_presigned_url(
            public_signer.generate_presigned_url("put_object", Params=params, ExpiresIn=ttl)
        ),
        "uploadHeaders": {"content-type": input.mimeType, "x-amz-meta-sha256": input.checksumSha256},
    }


@app.post("/multipart-completions", dependencies=[Depends(authorized)])
def multipart_completion(input: MultipartCompletion):
    if input.expectedByteSize > input.maximumByteSize:
        bridge_error(413, "UPLOAD_SIZE_LIMIT_EXCEEDED", "declared object exceeds the permitted size")
    try:
        head = internal_s3.head_object(Bucket=BUCKET, Key=input.objectKey)
        actual_length = int(head["ContentLength"])
    except Exception as error:
        raise HTTPException(status_code=503, detail="object storage unavailable") from error
    if actual_length > input.maximumByteSize:
        bridge_error(413, "UPLOAD_SIZE_LIMIT_EXCEEDED", "stored object exceeds the permitted size")
    if actual_length != input.expectedByteSize:
        bridge_error(422, "UPLOAD_CHECKSUM_MISMATCH", "stored object length does not match")

    try:
        response = internal_s3.get_object(Bucket=BUCKET, Key=input.objectKey)
    except Exception as error:
        raise HTTPException(status_code=503, detail="object storage unavailable") from error

    public_token = uuid.uuid4().hex
    private_only = input.privateOnly or input.objectKey.startswith("private/group-codes/")
    safe_key = f"private/verified/{public_token}" if private_only else f"public/{public_token}"
    with tempfile.TemporaryFile() as staged:
        byte_size, checksum, sample = ingest_and_scan(
            response["Body"], staged, input.expectedByteSize,
            input.maximumByteSize, input.expectedChecksumSha256,
        )
        mime_type = detected_mime(sample)
        if mime_type != input.expectedMimeType:
            bridge_error(422, "UPLOAD_MIME_MISMATCH", "stored object MIME type does not match")
        if private_only:
            try:
                staged.seek(0)
                with Image.open(staged) as image:
                    if image.width * image.height > 25_000_000:
                        raise ValueError("image dimensions exceed the permitted size")
                    image.verify()
                staged.seek(0)
                with Image.open(staged) as image:
                    image.load()
            except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as error:
                bridge_error(422, "UPLOAD_IMAGE_INVALID", "stored image cannot be decoded")
        thumbnail_key = f"public/{public_token}.thumbnail" if mime_type.startswith("image/") and not private_only else None
        thumbnail_file = generate_image_thumbnail(staged, mime_type) if thumbnail_key else None
        try:
            staged.seek(0)
            internal_s3.upload_fileobj(staged, BUCKET, safe_key, ExtraArgs={"ContentType": mime_type})
            if thumbnail_key and thumbnail_file:
                internal_s3.upload_fileobj(
                    thumbnail_file, BUCKET, thumbnail_key,
                    ExtraArgs={"ContentType": mime_type, "CacheControl": "public, max-age=31536000, immutable"},
                )
        except Exception as error:
            raise HTTPException(status_code=503, detail="safe media write failed") from error
        finally:
            if thumbnail_file:
                thumbnail_file.close()
    return {
        "objectKey": input.objectKey,
        "safeObjectKey": safe_key,
        "thumbnailObjectKey": thumbnail_key,
        "byteSize": byte_size,
        "checksumSha256": checksum,
        "detectedMimeType": mime_type,
        "sample": list(sample),
    }


@app.post("/read-urls", dependencies=[Depends(authorized)])
def read_url(input: ReadRequest):
    return {
        "url": externalize_presigned_url(public_signer.generate_presigned_url(
            "get_object", Params={"Bucket": BUCKET, "Key": input.objectKey},
            ExpiresIn=max(1, min(60, input.ttlSeconds)),
        ))
    }


@app.post("/objects/stream", dependencies=[Depends(authorized)])
def stream_object(input: ReadRequest):
    try:
        head = internal_s3.head_object(Bucket=BUCKET, Key=input.objectKey)
        content_length = int(head["ContentLength"])
        if content_length < 0 or content_length > MAX_MEDIA_BYTES:
            raise ValueError("invalid object length")
        response = internal_s3.get_object(Bucket=BUCKET, Key=input.objectKey)
        body = response["Body"]
        mime_type = response.get("ContentType") or head.get("ContentType") or "application/octet-stream"
    except Exception as error:
        raise HTTPException(status_code=503, detail="object storage unavailable") from error

    def chunks():
        try:
            while True:
                chunk = body.read(STREAM_CHUNK_BYTES)
                if not chunk:
                    break
                yield chunk
        finally:
            body.close()

    headers = {"Content-Length": str(content_length)}
    if head.get("ETag"):
        headers["ETag"] = str(head["ETag"])
    if head.get("LastModified"):
        headers["Last-Modified"] = format_datetime(head["LastModified"].astimezone(timezone.utc), usegmt=True)
    return StreamingResponse(chunks(), media_type=mime_type, headers=headers)
