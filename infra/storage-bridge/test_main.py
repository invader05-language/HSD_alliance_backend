import asyncio
from io import BytesIO
import os
import unittest
from datetime import datetime
from unittest.mock import patch

from fastapi import HTTPException
from PIL import Image

os.environ.setdefault("OBJECT_STORAGE_BRIDGE_TOKEN", "test-token")
os.environ.setdefault("OBJECT_STORAGE_BUCKET", "test-bucket")
os.environ.setdefault("OBJECT_STORAGE_ENDPOINT", "http://minio.test")
os.environ.setdefault("OBJECT_STORAGE_PUBLIC_ENDPOINT", "http://minio-public.test")
os.environ.setdefault("OBJECT_STORAGE_PUBLIC_PATH_PREFIX", "/storage")
os.environ.setdefault("OBJECT_STORAGE_ACCESS_KEY", "test-key")
os.environ.setdefault("OBJECT_STORAGE_SECRET_KEY", "test-secret")

import main


class FakeBody:
    def __init__(self, data: bytes):
        self.data = data
        self.offset = 0
        self.read_sizes = []
        self.closed = False

    def read(self, size: int):
        self.read_sizes.append(size)
        chunk = self.data[self.offset:self.offset + size]
        self.offset += len(chunk)
        return chunk

    def close(self):
        self.closed = True


class FakeS3:
    def __init__(self, content_length: int, data: bytes = b""):
        self.content_length = content_length
        self.body = FakeBody(data)
        self.get_calls = 0

    def head_object(self, **_kwargs):
        return {"ContentLength": self.content_length, "ContentType": "image/png"}

    def get_object(self, **_kwargs):
        self.get_calls += 1
        return {"Body": self.body, "ContentType": "image/png"}


class PresigningS3:
    def generate_presigned_url(self, operation, Params, ExpiresIn):
        return f"http://minio-public.test/{Params['Bucket']}/{Params['Key']}?operation={operation}&ttl={ExpiresIn}"


class ClosingUploadS3(FakeS3):
    def __init__(self, content_length: int, data: bytes):
        super().__init__(content_length, data)
        self.uploaded = []
        self.copied = []

    def upload_fileobj(self, fileobj, bucket, key, ExtraArgs=None):
        self.uploaded.append((bucket, key, ExtraArgs))

    def copy_object(self, **kwargs):
        self.copied.append(kwargs)


def completion(expected: int, maximum: int):
    return main.MultipartCompletion(
        storageUploadId="storage-upload", objectKey="private/object", parts=[],
        expectedByteSize=expected, expectedChecksumSha256="a" * 64,
        expectedMimeType="image/png", maximumByteSize=maximum,
    )


class StorageBridgeBoundsTest(unittest.TestCase):
    def test_production_signer_requires_https_and_an_origin_without_proxy_prefix(self):
        for endpoint in ('http://114.132.236.244', 'https://114.132.236.244/storage'):
            with self.assertRaises(ValueError):
                main.validate_public_endpoint(endpoint, require_https=True)
        self.assertEqual(main.validate_public_endpoint('https://114.132.236.244', require_https=True), 'https://114.132.236.244')

    def setUp(self):
        self.original_s3 = main.internal_s3

    def tearDown(self):
        main.internal_s3 = self.original_s3

    def test_externalizes_presigned_urls_after_signature(self):
        original_signer = main.public_signer
        main.public_signer = PresigningS3()
        try:
            result = main.multipart_intent(main.MultipartIntent(
                centerId="00000000-0000-0000-0000-000000000001",
                fileName="photo.png", mimeType="image/png", byteSize=1,
                checksumSha256="a" * 64, expiresAt=datetime.utcnow(),
            ))
        finally:
            main.public_signer = original_signer

        self.assertTrue(result["uploadUrl"].startswith("http://minio-public.test/storage/test-bucket/"))

    def test_rejects_actual_object_over_hard_limit_before_opening_body(self):
        storage = FakeS3(content_length=11)
        main.internal_s3 = storage

        with self.assertRaises(HTTPException) as raised:
            main.multipart_completion(completion(expected=10, maximum=10))

        self.assertEqual(raised.exception.status_code, 413)
        self.assertEqual(raised.exception.detail["code"], "UPLOAD_SIZE_LIMIT_EXCEEDED")
        self.assertEqual(storage.get_calls, 0)

    def test_rejects_actual_length_mismatch_before_opening_body(self):
        storage = FakeS3(content_length=17)
        main.internal_s3 = storage

        with self.assertRaises(HTTPException) as raised:
            main.multipart_completion(completion(expected=16, maximum=1024))

        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail["code"], "UPLOAD_CHECKSUM_MISMATCH")
        self.assertEqual(storage.get_calls, 0)

    def test_public_object_response_streams_bounded_chunks_without_key_headers(self):
        payload = b"x" * (main.STREAM_CHUNK_BYTES + 7)
        storage = FakeS3(content_length=len(payload), data=payload)
        main.internal_s3 = storage

        response = main.stream_object(main.ReadRequest(objectKey="safe/internal-key"))

        async def collect():
            chunks = []
            async for chunk in response.body_iterator:
                chunks.append(chunk)
            return b"".join(chunks)

        self.assertEqual(asyncio.run(collect()), payload)
        self.assertEqual(response.headers["content-length"], str(len(payload)))
        self.assertNotIn("safe/internal-key", str(dict(response.headers)))
        self.assertTrue(storage.body.closed)
        self.assertTrue(storage.body.read_sizes)
        self.assertTrue(all(size == main.STREAM_CHUNK_BYTES for size in storage.body.read_sizes))

    def test_image_thumbnail_uses_separate_server_side_upload_after_streamed_safe_upload(self):
        payload = b"\x89PNG\r\n\x1a\n" + b"x" * 8
        storage = ClosingUploadS3(content_length=len(payload), data=payload)
        main.internal_s3 = storage

        thumbnail = BytesIO(b"thumbnail")
        with patch.object(main, "ingest_and_scan", return_value=(len(payload), "a" * 64, payload[:32])), \
             patch.object(main, "generate_image_thumbnail", return_value=thumbnail):
            result = main.multipart_completion(completion(expected=len(payload), maximum=1024))

        self.assertEqual(len(storage.uploaded), 2)
        self.assertEqual(storage.uploaded[0][1], result["safeObjectKey"])
        self.assertEqual(storage.uploaded[1][1], result["thumbnailObjectKey"])
        self.assertEqual(storage.copied, [])

    def test_private_group_code_never_creates_a_public_object_or_thumbnail(self):
        image = BytesIO()
        Image.new("RGB", (40, 40), "white").save(image, format="PNG")
        payload = image.getvalue()
        storage = ClosingUploadS3(content_length=len(payload), data=payload)
        main.internal_s3 = storage
        request = completion(expected=len(payload), maximum=1024)
        request = main.MultipartCompletion(**{**request.model_dump(), "privateOnly": True})
        def staged_image(body, staged, *args):
            staged.write(payload)
            return (len(payload), "a" * 64, payload[:32])
        with patch.object(main, "ingest_and_scan", side_effect=staged_image), \
             patch.object(main, "generate_image_thumbnail", return_value=BytesIO(b"thumbnail")):
            result = main.multipart_completion(request)
        self.assertTrue(result["safeObjectKey"].startswith("private/verified/"))
        self.assertIsNone(result["thumbnailObjectKey"])
        self.assertEqual(len(storage.uploaded), 1)

    def test_private_group_code_rejects_header_only_fake_image(self):
        payload = b"\x89PNG\r\n\x1a\n" + b"x" * 8
        storage = ClosingUploadS3(content_length=len(payload), data=payload)
        main.internal_s3 = storage
        request = main.MultipartCompletion(**{**completion(expected=len(payload), maximum=1024).model_dump(), "privateOnly": True})
        def staged_image(body, staged, *args):
            staged.write(payload)
            return (len(payload), "a" * 64, payload[:32])
        with patch.object(main, "ingest_and_scan", side_effect=staged_image), self.assertRaises(HTTPException) as raised:
            main.multipart_completion(request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(storage.uploaded, [])

    def test_image_thumbnail_is_resized_and_keeps_image_content(self):
        source = BytesIO()
        Image.new("RGB", (1800, 1200), (191, 31, 48)).save(source, format="JPEG")
        source.seek(0)

        thumbnail = main.generate_image_thumbnail(source, "image/jpeg")
        with Image.open(thumbnail) as image:
            self.assertLessEqual(max(image.size), main.THUMBNAIL_MAX_EDGE)
            self.assertEqual(image.format, "JPEG")

    def test_stream_handles_botocore_utc_date_objects(self):
        from dateutil.tz import tzutc
        storage = FakeS3(content_length=1, data=b"x")
        storage.head_object = lambda **kwargs: {"ContentLength": 1, "LastModified": datetime(2026, 10, 14, tzinfo=tzutc())}
        main.internal_s3 = storage
        response = main.stream_object(main.ReadRequest(objectKey="private/verified/test"))
        self.assertEqual(response.headers["Last-Modified"], "Wed, 14 Oct 2026 00:00:00 GMT")


if __name__ == "__main__":
    unittest.main()
