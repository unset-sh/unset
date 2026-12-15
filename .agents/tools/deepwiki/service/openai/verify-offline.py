"""Run all adapter tests in the pinned image; deny real credentials and networking."""
import logging
import os
from pathlib import Path
import socket
import sys
import unittest
import warnings

os.environ.clear()
os.environ.update(PATH='/opt/venv/bin:/usr/local/bin:/usr/bin:/bin', HOME='/tmp',
    PYTHONPATH='/app', TIKTOKEN_CACHE_DIR='/opt/tiktoken_cache',
    OLLAMA_HOST='http://ollama:11434',DEEPWIKI_EMBEDDER_TYPE='ollama', PYTHONDONTWRITEBYTECODE='1')
import dotenv
dotenv.load_dotenv = lambda *args, **kwargs: False
dotenv.dotenv_values = lambda *args, **kwargs: {}

def deny(*args, **kwargs):
    raise AssertionError('Network denied during offline verification')

socket.socket.connect = deny
socket.socket.connect_ex = deny
socket.create_connection = deny
socket.getaddrinfo = deny
logging.disable(logging.CRITICAL)
warnings.filterwarnings('ignore', category=FutureWarning)
base = str(Path(__file__).parent)
sys.path.insert(0, base)
suite = unittest.defaultTestLoader.discover(base, pattern='test_*.py')
result = unittest.TextTestRunner(verbosity=2).run(suite)
raise SystemExit(0 if result.wasSuccessful() else 1)
