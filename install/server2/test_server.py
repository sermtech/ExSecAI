import io
import tempfile
import unittest
from pathlib import Path

import server as srv


class Server2UiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.orig_files = srv.FILES_DIR
        self.orig_folders = srv.FOLDERS_DIR
        self.orig_meta = srv.METADATA_FILE

        srv.FILES_DIR = base / 'files'
        srv.FOLDERS_DIR = base / 'folders'
        srv.METADATA_FILE = base / '.metadata.json'
        srv.FILES_DIR.mkdir(parents=True, exist_ok=True)
        srv.FOLDERS_DIR.mkdir(parents=True, exist_ok=True)

        srv.app.testing = True
        self.client = srv.app.test_client()

    def tearDown(self):
        srv.FILES_DIR = self.orig_files
        srv.FOLDERS_DIR = self.orig_folders
        srv.METADATA_FILE = self.orig_meta
        self.tmp.cleanup()

    def test_homepage_renders_modern_hero(self):
        response = self.client.get('/')
        self.assertEqual(response.status_code, 200)
        body = response.get_data(as_text=True)
        self.assertIn('Share files with style', body)
        self.assertIn('Command center', body)

    def test_test_page_removed(self):
        response = self.client.get('/test')
        self.assertEqual(response.status_code, 404)

    def test_upload_native_page_redirects_home_after_saving_files(self):
        response = self.client.post(
            '/upload-native-page',
            data={
                'file': [
                    (io.BytesIO(b'alpha'), 'a.txt'),
                    (io.BytesIO(b'beta'), 'b.txt'),
                ]
            },
            content_type='multipart/form-data'
        )

        self.assertEqual(response.status_code, 302)
        self.assertTrue(response.headers['Location'].startswith('/?uploaded='))
        files = list(srv.FILES_DIR.iterdir())
        self.assertEqual(len(files), 2)

    def test_share_page_renders_premium_download_cta(self):
        upload = self.client.post(
            '/upload',
            data={'file': (io.BytesIO(b'hello world'), 'hello.txt')},
            content_type='multipart/form-data'
        )
        self.assertEqual(upload.status_code, 201)
        file_id = upload.get_json()['file_id']

        response = self.client.get(f'/share/{file_id}')
        self.assertEqual(response.status_code, 200)
        body = response.get_data(as_text=True)
        self.assertIn('Download file', body)
        self.assertIn('hello.txt', body)

    def test_missing_share_page_is_branded(self):
        response = self.client.get('/share/doesnotexist')
        self.assertEqual(response.status_code, 200)
        body = response.get_data(as_text=True)
        self.assertIn('Link unavailable', body)


if __name__ == '__main__':
    unittest.main()
