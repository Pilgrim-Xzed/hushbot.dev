"""Offline control-server input and stream regressions; no display or Docker needed.

Uses synthetic pixels and intercepts every desktop action. Requires Pillow:

    python3 -m unittest discover -s infra/computer -p 'test_control.py'
"""

import importlib.util
import io
import itertools
import json
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image, ImageDraw

from egress import BASE_PORT, Egress


def _load_control(name, **env):
    """control.py as a fresh module, imported without a real control
    credential (main() is never called) and with egress off unless env turns
    it on; also the environment it left behind."""
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name("control.py"))
    module = importlib.util.module_from_spec(spec)
    with patch.dict(os.environ, {"HUSH_CONTROL_TOKEN": "synthetic-control-test-token", **env}):
        if "HUSH_EGRESS" not in env:
            os.environ.pop("HUSH_EGRESS", None)
        spec.loader.exec_module(module)
        left = dict(os.environ)
    return module, left


control, _ = _load_control("test_control_server")


class InputLatencyTests(unittest.TestCase):
    def setUp(self):
        self.env = {"DISPLAY": ":99"}
        self.patch = patch.object(control, "_xdotool")
        self.inject = self.patch.start()
        self.addCleanup(self.patch.stop)
        # A bot's input asks the screen's browser for the site, watched or
        # not (HandsOffTests); here the tab has none, so every input runs.
        origin = patch.object(control.BRIDGE_SERVER, "active_origin", return_value=(True, None))
        origin.start()
        self.addCleanup(origin.stop)

    def test_click_moves_and_clicks_in_one_process(self):
        control.run_action({"type": "click", "x": 32, "y": 48}, self.env)
        self.inject.assert_called_once_with(["mousemove", "--", "32", "48", "click", "1"], self.env)

    def test_double_click_keeps_its_recognition_delay(self):
        control.run_action({"type": "click", "x": 32, "y": 48, "button": "right", "double": True}, self.env)
        self.inject.assert_called_once_with(
            ["mousemove", "--", "32", "48", "click", "--repeat", "2", "--delay", "120", "3"],
            self.env,
        )

    def test_scroll_is_one_process_without_default_repeat_pause(self):
        control.run_action({"type": "scroll", "x": 32, "y": 48, "direction": "down", "amount": 6}, self.env)
        self.inject.assert_called_once_with(
            ["mousemove", "--", "32", "48", "click", "--repeat", "6", "--delay", "1", "5"],
            self.env,
        )

    def test_scroll_repeat_remains_bounded(self):
        control.run_action({"type": "scroll", "x": 0, "y": 0, "direction": "up", "amount": 1000}, self.env)
        self.assertEqual(self.inject.call_args.args[0],
                         ["mousemove", "--", "0", "0", "click", "--repeat", "10", "--delay", "1", "4"])

    def test_typing_has_short_delay_and_keeps_text_as_one_literal_argument(self):
        text = "sample; exec echo --delay 99"
        control.run_action({"type": "type", "text": text}, self.env)
        args, env = self.inject.call_args.args
        self.assertEqual(args, ["type", "--clearmodifiers", "--delay", "1", "--", text])
        self.assertEqual(env, self.env)
        self.assertGreaterEqual(self.inject.call_args.kwargs["timeout"], control.ACTION_TIMEOUT_SEC)

    def test_key_sequence_overrides_default_typing_delay(self):
        control.run_action({"type": "key", "keys": "ctrl+l Return"}, self.env)
        self.inject.assert_called_once_with(
            ["key", "--clearmodifiers", "--delay", "1", "ctrl+l", "Return"], self.env,
        )

    def test_long_typing_fits_batch_and_control_request_budgets(self):
        # 3,500 characters at the former 35ms delay exceeded the adapters'
        # 120s deadline while the batch guard accepted it. No real typing here.
        screen = SimpleNamespace(id=None, input_lock=threading.Lock(), env=self.env, broadcast=Mock())
        for length in (3500, control.MAX_TEXT_LEN):
            with self.subTest(length=length), patch.object(control, "screen_for", return_value=screen):
                actions = [{"type": "type", "text": "x" * length}]
                self.assertEqual(control.handle_act({"actions": actions}), {"ok": True})
                args = self.inject.call_args.args[0]
                injection_seconds = len(args[-1]) * int(args[args.index("--delay") + 1]) / 1000
                batch_seconds = control._batch_seconds(actions)
                self.assertLessEqual(injection_seconds, batch_seconds)
                self.assertLessEqual(batch_seconds, control.MAX_BATCH_SECONDS)
                timeout = self.inject.call_args.kwargs["timeout"]
                self.assertGreaterEqual(timeout, injection_seconds + control.ACTION_TIMEOUT_SEC)
                self.assertLess(timeout, 120)

    def test_batch_guard_accounts_for_a_slower_injection_delay(self):
        with patch.object(control, "INPUT_KEY_DELAY_MS", 35):
            for actions in ([{"type": "type", "text": "x" * 3500}],
                            [{"type": "type", "text": "x" * 1000}] * 2):
                with self.subTest(count=len(actions)):
                    with self.assertRaisesRegex(control.RequestError, "^batch too long$"):
                        control.handle_act({"actions": actions})
        self.inject.assert_not_called()

    def test_invalid_commands_never_start_an_input_process(self):
        invalid = [
            {"type": "click", "x": "1 click 1", "y": 0},
            {"type": "click", "x": True, "y": 0},
            {"type": "click", "x": 0, "y": 0, "button": "1 exec"},
            {"type": "click", "x": 0, "y": 0, "double": "true"},
            {"type": "scroll", "x": 0, "y": 0, "direction": "down", "amount": True},
            {"type": "scroll", "x": 0, "y": 0, "direction": "exec"},
            {"type": "key", "keys": "ctrl+l exec"},
            {"type": "key", "keys": "--delay 100"},
            {"type": "type", "text": "bad\0text"},
            {"type": "type", "text": "x" * (control.MAX_TEXT_LEN + 1)},
        ]
        for action in invalid:
            with self.subTest(kind=action["type"]):
                with self.assertRaises(control.RequestError):
                    control.run_action(action, self.env)
        self.inject.assert_not_called()

    def test_batch_wakes_capture_even_when_input_fails(self):
        screen = SimpleNamespace(id=None, input_lock=threading.Lock(), env=self.env, broadcast=Mock())
        self.inject.side_effect = RuntimeError("synthetic input failure")
        with patch.object(control, "screen_for", return_value=screen):
            with self.assertRaisesRegex(RuntimeError, "^action 0 failed$"):
                control.handle_act({"actions": [{"type": "key", "keys": "Return"}]})
        screen.broadcast.wake.assert_called_once_with()


class ScreenStreamingTests(unittest.TestCase):
    def test_frame_keeps_coordinates_while_scaling_wire_pixels(self):
        image = Image.new("RGB", (1920, 1200), (80, 100, 120))
        part = control.encode_stream_frame(image)
        headers, body = part.split(b"\r\n\r\n", 1)
        payload = body[:-2]
        self.assertTrue(headers.startswith(b"--hushframe\r\nContent-Type: image/jpeg\r\n"))
        self.assertIn(b"X-Screen-Size: 1920x1200", headers)
        self.assertIn(f"Content-Length: {len(payload)}".encode(), headers)
        decoded = Image.open(io.BytesIO(payload))
        self.assertEqual(decoded.size, (1440, 900))

    def test_slow_viewer_keeps_only_the_newest_frame(self):
        slot = queue.Queue(maxsize=1)
        for frame in (b"older", b"middle", b"newest"):
            control._offer(slot, frame)
        self.assertEqual(slot.qsize(), 1)
        self.assertEqual(slot.get_nowait(), b"newest")

    def test_capture_budget_subtracts_work_and_has_no_frame_backlog(self):
        broadcast = control.ScreenBroadcast(":99")
        slot = queue.Queue(maxsize=1)
        broadcast._slots.add(slot)
        clock = SimpleNamespace(now=0.0, waits=[], captures=0)

        def grab(**_kwargs):
            clock.now += 0.004
            clock.captures += 1
            return Image.new("RGB", (8, 8), (clock.captures, 0, 0))

        def encode(_image):
            clock.now += 0.008
            return f"sample-frame-{clock.captures}".encode()

        def wait(seconds):
            clock.waits.append(seconds)
            clock.now += seconds
            if len(clock.waits) == 3:
                broadcast._slots.clear()

        broadcast._wake = SimpleNamespace(wait=wait, clear=lambda: None)
        with patch.object(control.time, "monotonic", side_effect=lambda: clock.now), \
             patch.object(control.ImageGrab, "grab", side_effect=grab), \
             patch.object(control, "encode_stream_frame", side_effect=encode):
            broadcast._run()

        self.assertEqual(clock.captures, 3)
        for pause in clock.waits:
            # The new capture cadence leaves room for the synthetic 12ms of work.
            self.assertAlmostEqual(pause + 0.012, 1 / 24)
        self.assertEqual(slot.get_nowait(), b"sample-frame-3")
        self.assertIsNone(broadcast._thread)

    def test_encoding_failure_retries_the_same_pixels_and_resumes_frames(self):
        broadcast = control.ScreenBroadcast(":99")
        slot = queue.Queue(maxsize=1)
        broadcast._slots.add(slot)
        pauses = []
        broadcast._wake = SimpleNamespace(
            wait=lambda _seconds: broadcast._slots.clear(), clear=lambda: None
        )
        # The same pixels must still be encoded on retry: a failed frame
        # must not update the change cache or leave a permanently dead worker.
        with patch.object(control.ImageGrab, "grab", return_value=Image.new("RGB", (8, 8))), \
             patch.object(control, "encode_stream_frame", side_effect=[
                 RuntimeError("synthetic encoding failure"), b"recovered-frame"
             ]) as encode, \
             patch.object(control.time, "sleep", side_effect=pauses.append):
            broadcast._run()
        self.assertEqual(encode.call_count, 2)
        self.assertEqual(pauses, [0.5])
        self.assertEqual(slot.get_nowait(), b"recovered-frame")
        self.assertEqual(broadcast._last[0], b"recovered-frame")
        self.assertIsNone(broadcast._thread)

    def test_repeated_encoding_failure_stops_when_last_viewer_leaves(self):
        broadcast = control.ScreenBroadcast(":99")
        broadcast._slots.add(queue.Queue(maxsize=1))
        with patch.object(control.ImageGrab, "grab", return_value=Image.new("RGB", (8, 8))), \
             patch.object(control, "encode_stream_frame", side_effect=RuntimeError("synthetic failure")) as encode, \
             patch.object(control.time, "sleep", side_effect=lambda _seconds: broadcast._slots.clear()) as pause:
            broadcast._run()
        encode.assert_called_once()
        pause.assert_called_once_with(0.5)
        self.assertIsNone(broadcast._last)
        self.assertIsNone(broadcast._thread)

    def test_unchanged_screen_skips_encoding_until_keepalive(self):
        broadcast = control.ScreenBroadcast(":99")
        broadcast._slots.add(queue.Queue(maxsize=1))
        clock = SimpleNamespace(now=0.0, ticks=0)

        def wait(seconds):
            clock.now += seconds
            clock.ticks += 1
            if clock.ticks == 3:
                broadcast._slots.clear()

        broadcast._wake = SimpleNamespace(wait=wait, clear=lambda: None)
        with patch.object(control.time, "monotonic", side_effect=lambda: clock.now), \
             patch.object(control.ImageGrab, "grab", return_value=Image.new("RGB", (8, 8))), \
             patch.object(control, "encode_stream_frame", return_value=b"sample-frame") as encode:
            broadcast._run()
        encode.assert_called_once()


class FakeFrameTimer:
    def __init__(self, delay, callback):
        self.delay = delay
        self.callback = callback
        self.started = False
        self.cancelled = False
        self.daemon = False

    def start(self):
        self.started = True

    def cancel(self):
        self.cancelled = True

    def fire(self):
        # Deliberately callable after cancel to model an already-dispatched callback.
        self.callback()


class ScreenFrameTests(unittest.TestCase):
    def setUp(self):
        self.timers = []

        def timer(delay, callback):
            created = FakeFrameTimer(delay, callback)
            self.timers.append(created)
            return created

        timer_patch = patch.object(control.threading, "Timer", side_effect=timer)
        timer_patch.start()
        self.addCleanup(timer_patch.stop)
        self.image = Image.new("RGB", (640, 400), (40, 50, 60))
        self.frames = control.ScreenFrames(":99")
        self.addCleanup(self.frames.reset)
        self.capture = patch.object(control, "grab_screen", side_effect=lambda _display: self.image)
        self.capture.start()
        self.addCleanup(self.capture.stop)

    def test_full_frame_names_canvas_physical_screen_and_independent_revision(self):
        status, mime, metadata, payload = self.frames.capture(None, 1440)
        self.assertEqual((status, mime), (200, "image/jpeg"))
        self.assertEqual((metadata["width"], metadata["height"]), (640, 400))
        self.assertEqual(metadata["screen"], {"width": 640, "height": 400})
        self.assertRegex(metadata["revision"], r"^[A-Za-z0-9_-]{1,80}$")
        self.assertNotIn("patch", metadata)
        self.assertEqual(Image.open(io.BytesIO(payload)).size, (640, 400))

    def test_unchanged_valid_base_has_no_binary_payload_or_new_revision(self):
        first = self.frames.capture(None, 1440)[2]
        status, mime, metadata, payload = self.frames.capture(first["revision"], 1440)
        self.assertEqual((status, mime, payload), (204, None, b""))
        self.assertEqual(metadata, first)
        self.assertEqual(len(self.frames._entries), 1)

    def test_small_change_sends_lossless_patch_in_encoded_canvas_coordinates(self):
        base = self.frames.capture(None, 640)[2]["revision"]
        ImageDraw.Draw(self.image).rectangle((20, 30, 39, 44), fill=(160, 70, 80))
        status, mime, metadata, payload = self.frames.capture(base, 640)
        self.assertEqual((status, mime), (200, "image/png"))
        self.assertEqual(metadata["patch"], {"base": base, "x": 19, "y": 29, "width": 22, "height": 17})
        self.assertEqual((metadata["width"], metadata["height"]), (640, 400))
        patch_image = Image.open(io.BytesIO(payload)).convert("RGB")
        self.assertEqual(patch_image.size, (22, 17))
        self.assertEqual(patch_image.getpixel((1, 1)), (160, 70, 80))
        self.assertEqual(patch_image.getpixel((0, 0)), (40, 50, 60))

    def test_large_patch_encodes_once_and_preserves_delta_metadata(self):
        base = self.frames.capture(None, 640)[2]["revision"]
        ImageDraw.Draw(self.image).rectangle((20, 30, 179, 149), fill=(160, 70, 80))
        with patch.object(control, "encode_frame_image", wraps=control.encode_frame_image) as encode:
            status, mime, metadata, payload = self.frames.capture(base, 640)
        self.assertEqual((status, mime), (200, "image/jpeg"))
        self.assertEqual([call.args[1] for call in encode.call_args_list], ["JPEG"])
        self.assertEqual(metadata["patch"], {"base": base, "x": 19, "y": 29, "width": 162, "height": 122})
        self.assertEqual(Image.open(io.BytesIO(payload)).size, (162, 122))
        self.assertEqual(self.frames.capture(metadata["revision"], 640)[0], 204)

    def test_lossless_candidate_has_a_fixed_pixel_budget(self):
        for size, expected in (((128, 128), ["JPEG", "PNG"]), ((129, 128), ["JPEG"])):
            with self.subTest(size=size):
                image = Image.new("RGB", size, (40, 50, 60))
                with patch.object(control, "encode_frame_image", wraps=control.encode_frame_image) as encode:
                    payload, mime = control.encode_frame_patch(image)
                self.assertEqual([call.args[1] for call in encode.call_args_list], expected)
                self.assertEqual(Image.open(io.BytesIO(payload)).size, size)
                self.assertEqual(mime, "image/png" if len(expected) == 2 else "image/jpeg")

    def test_small_patch_keeps_jpeg_when_lossless_candidate_is_larger(self):
        image = Image.new("RGB", (20, 20))
        with patch.object(control, "encode_frame_image", side_effect=[b"jpeg", b"larger png"]):
            self.assertEqual(control.encode_frame_patch(image), (b"jpeg", "image/jpeg"))

    def test_patch_padding_stays_inside_encoded_canvas_edges(self):
        for x, y in ((0, 0), (639, 399)):
            with self.subTest(x=x, y=y):
                self.image = Image.new("RGB", (640, 400), (40, 50, 60))
                base = self.frames.capture(None, 640)[2]["revision"]
                self.image.putpixel((x, y), (160, 70, 80))
                patch = self.frames.capture(base, 640)[2]["patch"]
                self.assertEqual(patch, {"base": base, "x": max(0, x - 1), "y": max(0, y - 1), "width": 2, "height": 2})

    def test_delta_uses_requested_base_not_the_latest_other_viewer_frame(self):
        base = self.frames.capture(None, 640)[2]["revision"]
        ImageDraw.Draw(self.image).rectangle((10, 10, 19, 19), fill=(90, 100, 110))
        newer = self.frames.capture(base, 640)[2]["revision"]
        ImageDraw.Draw(self.image).rectangle((30, 20, 39, 29), fill=(160, 70, 80))
        metadata = self.frames.capture(base, 640)[2]
        self.assertEqual(metadata["patch"], {"base": base, "x": 9, "y": 9, "width": 32, "height": 22})
        self.assertNotEqual(metadata["patch"]["base"], newer)

    def test_large_change_uses_an_independent_full_frame(self):
        base = self.frames.capture(None, 640)[2]["revision"]
        self.image.paste((90, 100, 110), (0, 0, 640, 300))
        status, mime, metadata, payload = self.frames.capture(base, 640)
        self.assertEqual((status, mime), (200, "image/jpeg"))
        self.assertNotIn("patch", metadata)
        self.assertEqual(Image.open(io.BytesIO(payload)).size, (640, 400))

    def test_unknown_and_restarted_bases_get_full_frames(self):
        base = self.frames.capture(None, 640)[2]["revision"]
        self.assertNotIn("patch", self.frames.capture("unknown", 640)[2])
        self.frames.reset()
        response = self.frames.capture(base, 640)
        self.assertEqual(response[0], 200)
        self.assertNotIn("patch", response[2])
        self.assertNotEqual(response[2]["revision"].split("_")[0], base.split("_")[0])

    def test_size_change_and_physical_screen_change_invalidate_base(self):
        self.image = Image.new("RGB", (1920, 1200), (40, 50, 60))
        first = self.frames.capture(None, 1440)[2]
        second = self.frames.capture(first["revision"], 960)
        self.assertEqual(second[0], 200)
        self.assertEqual((second[2]["width"], second[2]["height"]), (960, 600))
        self.assertNotIn("patch", second[2])
        self.image = Image.new("RGB", (960, 600), (40, 50, 60))
        third = self.frames.capture(second[2]["revision"], 960)
        self.assertEqual(third[0], 200)
        self.assertEqual(third[2]["screen"], {"width": 960, "height": 600})
        self.assertNotIn("patch", third[2])

    def test_revision_count_and_byte_budget_evict_old_bases(self):
        base = self.frames.capture(None, 640)[2]["revision"]
        for _ in range(4):
            self.frames.capture(None, 640)
        self.assertEqual(len(self.frames._entries), control.FRAME_CACHE_REVISIONS)
        self.assertNotIn(base, self.frames._entries)
        self.assertEqual(self.frames.capture(base, 640)[0], 200)
        with patch.object(control, "FRAME_CACHE_BYTES", 640 * 400 * 4):
            self.frames.capture(None, 640)
            self.assertEqual(len(self.frames._entries), 1)
            self.assertLessEqual(self.frames._bytes, control.FRAME_CACHE_BYTES)

    def test_expired_base_and_oversized_capture_are_not_retained(self):
        with patch.object(control.time, "monotonic", return_value=10):
            base = self.frames.capture(None, 640)[2]["revision"]
        with patch.object(control.time, "monotonic", return_value=10 + control.FRAME_CACHE_TTL_SEC):
            self.assertEqual(self.frames.capture(base, 640)[0], 200)
        self.assertNotIn(base, self.frames._entries)
        self.frames.reset()
        with patch.object(control, "FRAME_CACHE_BYTES", 8):
            response = self.frames.capture(None, 640)
            self.assertEqual(response[0], 200)
            self.assertEqual(self.frames._bytes, 0)
            self.assertEqual(len(self.frames._entries), 0)

    def test_idle_cache_expires_without_another_capture(self):
        with patch.object(control.time, "monotonic", return_value=100):
            for _ in range(6):
                self.frames.capture(None, 640)
        self.assertEqual(len(self.timers), 1)
        timer = self.timers[0]
        self.assertTrue(timer.started)
        self.assertTrue(timer.daemon)
        self.assertEqual(timer.delay, control.FRAME_CACHE_TTL_SEC)
        self.assertGreater(self.frames._bytes, 0)
        with patch.object(control.time, "monotonic", return_value=100 + control.FRAME_CACHE_TTL_SEC):
            timer.fire()
        self.assertEqual(len(self.frames._entries), 0)
        self.assertEqual(self.frames._bytes, 0)
        self.assertIsNone(self.frames._cleanup_timer)
        self.assertEqual(len(self.timers), 1)

    def test_refresh_keeps_one_timer_then_reschedules_only_remaining_lifetime(self):
        with patch.object(control.time, "monotonic", return_value=100):
            revision = self.frames.capture(None, 640)[2]["revision"]
        first = self.timers[0]
        with patch.object(control.time, "monotonic", return_value=105):
            self.assertEqual(self.frames.capture(revision, 640)[0], 204)
        self.assertEqual(len(self.timers), 1)
        with patch.object(control.time, "monotonic", return_value=110):
            first.fire()
        self.assertIn(revision, self.frames._entries)
        self.assertEqual(len(self.timers), 2)
        next_timer = self.timers[1]
        self.assertEqual(next_timer.delay, 5)
        # A stale callback cannot remove or replace the next timer.
        first.fire()
        self.assertIs(self.frames._cleanup_timer, next_timer)
        with patch.object(control.time, "monotonic", return_value=115):
            next_timer.fire()
        self.assertEqual(self.frames._bytes, 0)
        self.assertIsNone(self.frames._cleanup_timer)

    def test_reset_cancels_timer_and_old_callback_cannot_prune_new_generation(self):
        with patch.object(control.time, "monotonic", return_value=100):
            self.frames.capture(None, 640)
            old_timer = self.timers[0]
            self.frames.reset()
            revision = self.frames.capture(None, 640)[2]["revision"]
        new_timer = self.timers[1]
        self.assertTrue(old_timer.cancelled)
        # Simulate reset while the old timer was already waiting for the lock.
        with patch.object(control.time, "monotonic", return_value=200):
            old_timer.fire()
        self.assertIn(revision, self.frames._entries)
        self.assertIs(self.frames._cleanup_timer, new_timer)
        self.assertFalse(new_timer.cancelled)
        self.assertEqual(len(self.timers), 2)
        self.frames.reset()
        self.assertTrue(new_timer.cancelled)
        self.assertIsNone(self.frames._cleanup_timer)

    def test_failed_encoding_does_not_create_a_usable_revision(self):
        with patch.object(control, "encode_frame_image", side_effect=RuntimeError("synthetic encoding failure")):
            with self.assertRaises(RuntimeError):
                self.frames.capture(None, 640)
        self.assertEqual(len(self.frames._entries), 0)
        self.assertEqual(self.frames.capture(None, 640)[0], 200)

    def test_request_clamps_quantizes_and_validates_all_fields(self):
        self.assertEqual(control.frame_request(""), (None, None, 1440))
        for raw, expected in (("0", 640), ("320", 640), ("640", 640), ("641", 960), ("960", 960), ("961", 1440), ("99999999", 1440)):
            self.assertEqual(control.frame_request(f"maxWidth={raw}")[2], expected)
        self.assertEqual(control.frame_request("screen=bot-one&after=rev_2&maxWidth=900"), ("bot-one", "rev_2", 960))
        for query in ("screen=", "screen=../bad", "screen=one&screen=two", "after=", "after=" + "a" * 81, "after=bad%2Frev", "after=a&after=b", "maxWidth=1.2", "maxWidth=-1", "maxWidth=abc", "maxWidth=1&maxWidth=2", "extra=true"):
            with self.subTest(query=query):
                with self.assertRaises(control.RequestError):
                    control.frame_request(query)

    def handler(self, query="", authorized=True):
        handler = object.__new__(control.Handler)
        handler.path = "/v1/frame" + ("?" + query if query else "")
        handler.headers = {"Authorization": "Bearer synthetic-control-test-token"} if authorized else {}
        handler.wfile = io.BytesIO()
        handler.send_response = Mock()
        handler.send_header = Mock()
        handler.end_headers = Mock()
        return handler

    def test_endpoint_returns_binary_metadata_and_204_without_a_body(self):
        with patch.object(control.SCREENS, "get", return_value=SimpleNamespace(frames=self.frames)) as get:
            first = self.handler("screen=bot-one&maxWidth=640")
            first.do_GET()
            get.assert_called_once_with("bot-one")
            first.send_response.assert_called_once_with(200)
            headers = dict(call.args for call in first.send_header.call_args_list)
            metadata = json.loads(headers["X-Hush-Frame"])
            self.assertEqual(headers["Content-Type"], "image/jpeg")
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(int(headers["Content-Length"]), len(first.wfile.getvalue()))
            second = self.handler("screen=bot-one&maxWidth=640&after=" + metadata["revision"])
            second.do_GET()
            second.send_response.assert_called_once_with(204)
            self.assertEqual(second.wfile.getvalue(), b"")
            self.assertNotIn("Content-Length", dict(call.args for call in second.send_header.call_args_list))

    def test_bad_or_unauthorized_request_never_starts_a_screen(self):
        with patch.object(control.SCREENS, "get") as get:
            unauthorized = self.handler(authorized=False)
            unauthorized.do_GET()
            unauthorized.send_response.assert_called_once_with(401)
            invalid = self.handler("screen=../bad")
            invalid.do_GET()
            invalid.send_response.assert_called_once_with(400)
            get.assert_not_called()

    def test_capture_failure_returns_only_fixed_error_copy(self):
        with patch.object(control.SCREENS, "get", return_value=SimpleNamespace(frames=self.frames)), \
             patch.object(control, "grab_screen", side_effect=RuntimeError("synthetic private content")):
            handler = self.handler()
            handler.do_GET()
        handler.send_response.assert_called_once_with(500)
        self.assertEqual(json.loads(handler.wfile.getvalue()), {"error": "internal error"})


class ChallengeTests(unittest.TestCase):
    """What a screen's browser reports about the page on it reaches the bot's
    harness with every observation, and alone through a cheap GET."""

    REPORT = {"kind": "cloudflare", "origin": "https://example.test"}

    def handler(self, path, authorized=True):
        handler = object.__new__(control.Handler)
        handler.path = path
        handler.headers = {"Authorization": "Bearer synthetic-control-test-token"} if authorized else {}
        handler.wfile = io.BytesIO()
        handler.send_response = Mock()
        handler.send_header = Mock()
        handler.end_headers = Mock()
        return handler

    def test_observe_carries_the_screens_human_check(self):
        screen = SimpleNamespace(id="bot-one", display=":99")
        for report in (self.REPORT, None):
            with self.subTest(report=report):
                with patch.object(control, "screen_for", return_value=screen), \
                     patch.object(control, "grab_screen", return_value=Image.new("RGB", (64, 40))), \
                     patch.object(control.BRIDGE_SERVER, "challenge", return_value=report) as challenge:
                    result = control.handle_observe({"screen": "bot-one", "maxWidth": 32})
                challenge.assert_called_once_with("bot-one")
                self.assertEqual(result["challenge"], report)
                self.assertEqual((result["width"], result["height"]), (32, 20))

    def test_challenge_endpoint_answers_without_capturing_or_starting_a_screen(self):
        with patch.object(control.SCREENS, "get") as get, \
             patch.object(control, "grab_screen") as grab, \
             patch.object(control.BRIDGE_SERVER, "challenge", return_value=self.REPORT) as challenge:
            named = self.handler("/v1/challenge?screen=bot-one")
            named.do_GET()
            named.send_response.assert_called_once_with(200)
            self.assertEqual(json.loads(named.wfile.getvalue()), {"challenge": self.REPORT})
            challenge.assert_called_once_with("bot-one")
            default = self.handler("/v1/challenge")
            default.do_GET()
            default.send_response.assert_called_once_with(200)
            challenge.assert_called_with(None)
        get.assert_not_called()
        grab.assert_not_called()

    def test_challenge_endpoint_rejects_bad_screens_and_strangers(self):
        with patch.object(control.BRIDGE_SERVER, "challenge") as challenge:
            invalid = self.handler("/v1/challenge?screen=../bad")
            invalid.do_GET()
            invalid.send_response.assert_called_once_with(400)
            unauthorized = self.handler("/v1/challenge?screen=bot-one", authorized=False)
            unauthorized.do_GET()
            unauthorized.send_response.assert_called_once_with(401)
        challenge.assert_not_called()


class ScreenCapacityTests(unittest.TestCase):
    """At the cap a new screen takes the display of the least recently used
    idle one; desktop programs are intercepted, so no display is needed."""

    def setUp(self):
        self.now = 1_000.0
        self.screens = control.Screens(clock=lambda: self.now)
        self.addCleanup(self.screens.release)
        self.events = []
        self.browsers = {}
        pids = itertools.count(50_000)

        def spawn(screen, program, argv):
            if program == "xvfb":
                self.events.append(("start", screen.id, argv[1]))
            proc = SimpleNamespace(pid=next(pids), returncode=None)
            screen._procs.append(proc)
            return proc

        for name, value in (
            ("_spawn", spawn),
            ("_wait_ready", lambda _screen: True),
            ("_run", lambda _screen, _argv: None),
            ("retire", lambda screen: self.events.append(("retire", screen.id, screen.display))),
        ):
            patcher = patch.object(control.Screen, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        for name, value in (
            ("COMPOSITOR_SETTLE_SEC", 0),
            ("_signal_group", Mock()),
            ("_screen_browser_pids", lambda screen_id: self.browsers.get(screen_id, [])),
            ("_stop_browsers", lambda pids: self.events.append(("stop browsers", pids))),
        ):
            patcher = patch.object(control, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def use(self, screen_id):
        """One whole request on a screen."""
        screen = self.screens.get(screen_id)
        self.screens.release()
        return screen

    def fill(self):
        """Every display taken: bot-0 (least recently used) to bot-19, a second apart."""
        for index in range(control.MAX_SCREENS):
            self.use(f"bot-{index}")
            self.now += 1

    def test_new_screen_at_the_cap_takes_the_least_recently_used_idle_display(self):
        self.fill()
        self.assertEqual(
            [screen.display for screen in self.screens.all()[1:]],
            [f":{number}" for number in range(2, 2 + control.MAX_SCREENS)],
        )
        self.now += control.SCREEN_IDLE_SEC
        self.events.clear()
        screen = self.use("bot-new")
        # The old desktop is down before the new X server takes its display.
        self.assertEqual(
            self.events, [("retire", "bot-0", ":2"), ("stop browsers", []), ("start", "bot-new", ":2")]
        )
        self.assertEqual(screen.display, ":2")
        self.assertIsNone(self.screens.find("bot-0"))
        self.assertEqual(len(self.screens.all()), 1 + control.MAX_SCREENS)
        self.events.clear()
        self.assertEqual(self.use("bot-newer").display, ":3")
        self.assertEqual(self.events[0], ("retire", "bot-1", ":3"))

    def test_a_screen_used_within_the_idle_window_is_never_taken(self):
        self.fill()
        self.now = 1_000 + control.SCREEN_IDLE_SEC - 0.5
        with self.assertRaises(control.NoFreeScreen):
            self.screens.get("bot-new")
        # A frame viewer keeps polling bot-0, the least recently used screen.
        for _ in range(2 * control.SCREEN_IDLE_SEC):
            self.now += 1
            self.use("bot-0")
        self.assertEqual(self.use("bot-new").display, ":3")
        self.assertEqual(self.screens.find("bot-0").display, ":2")
        self.assertNotIn(("retire", "bot-0", ":2"), self.events)

    def test_a_screen_in_use_is_never_taken_and_all_in_use_still_refuses(self):
        # An open stream on bot-0 from its own request thread, for the whole test.
        watching, done = threading.Event(), threading.Event()

        def stream():
            self.screens.get("bot-0")
            watching.set()
            done.wait(5)
            self.screens.release()

        viewer = threading.Thread(target=stream)
        viewer.start()
        self.addCleanup(viewer.join)
        self.addCleanup(done.set)
        self.assertTrue(watching.wait(5))
        self.fill()
        self.now += 10 * control.SCREEN_IDLE_SEC
        # bot-0 is the least recently used, yet bot-1's display is the one taken.
        self.assertEqual(self.use("bot-new").display, ":3")
        self.assertEqual(self.screens.find("bot-0").display, ":2")
        # Every screen in use by a request (this thread holds the rest): refused.
        for screen in self.screens.all()[1:]:
            self.screens.get(screen.id)
        self.now += 10 * control.SCREEN_IDLE_SEC
        self.events.clear()
        with self.assertRaises(control.NoFreeScreen):
            self.screens.get("bot-late")
        self.assertEqual(self.events, [])
        self.screens.release()
        self.now += control.SCREEN_IDLE_SEC
        self.assertNotEqual(self.use("bot-late").display, ":2")
        done.set()
        viewer.join()
        self.assertEqual(self.screens.find("bot-0").leases, 0)

    def test_a_retired_screen_comes_back_with_its_profile(self):
        self.fill()
        self.now += control.SCREEN_IDLE_SEC
        self.use("bot-new")
        self.assertIsNone(self.screens.find("bot-0"))
        # bot-0's browser is still closing when its bot returns.
        self.browsers["bot-0"] = [4242]
        self.events.clear()
        screen = self.use("bot-0")
        self.assertEqual(
            self.events, [("retire", "bot-1", ":3"), ("stop browsers", [4242]), ("start", "bot-0", ":3")]
        )
        self.assertIs(self.screens.find("bot-0"), screen)
        # HUSH_SCREEN picks the same on-disk Chromium profile (90-hush).
        self.assertEqual(screen.env["HUSH_SCREEN"], "bot-0")

    def test_a_screen_takes_its_displays_route_once_its_stale_browsers_are_gone(self):
        egress = Mock()
        egress.bind.side_effect = lambda number, screen_id: self.events.append(("bind", number, screen_id))
        self.browsers["bot-one"] = [4242]
        with patch.object(control, "EGRESS", egress):
            self.screens.default.ensure_started()
            self.use("bot-one")
        self.assertEqual(self.events, [
            ("bind", 1, None),
            ("start", None, ":1"),
            ("stop browsers", [4242]),
            ("bind", 2, "bot-one"),
            ("start", "bot-one", ":2"),
        ])
        egress.unbind.assert_not_called()

    def post_act(self, body):
        """POST /v1/act through the request handler, as the server runs it."""
        raw = json.dumps(body).encode()
        handler = object.__new__(control.Handler)
        handler.rfile = io.BytesIO(
            b"POST /v1/act HTTP/1.0\r\nAuthorization: Bearer synthetic-control-test-token\r\n"
            b"Content-Length: %d\r\n\r\n%s" % (len(raw), raw)
        )
        handler.wfile = io.BytesIO()
        handler.client_address = ("127.0.0.1", 0)
        # A bot's input asks the screen's browser for the site (HandsOffTests);
        # here the tab has none, so the input reaches validation.
        with patch.object(control, "SCREENS", self.screens), \
             patch.object(control.BRIDGE_SERVER, "active_origin", return_value=(True, None)):
            handler.handle_one_request()
        return handler.wfile.getvalue().split(b" ", 2)[1]

    def test_a_request_holds_its_screen_until_it_ends_however_it_ends(self):
        self.fill()
        self.assertEqual(self.post_act({"screen": "bot-0", "actions": []}), b"200")
        self.assertEqual(self.screens.find("bot-0").leases, 0)
        self.assertEqual(self.post_act({"screen": "bot-0", "actions": [{"type": "unknown"}]}), b"400")
        self.assertEqual(self.screens.find("bot-0").leases, 0)
        self.assertEqual(self.post_act({"screen": "bot-late", "actions": []}), b"503")


class ScreenRetireTests(unittest.TestCase):
    def setUp(self):
        self.screen = control.Screen("bot-one", 7)
        self.xvfb = SimpleNamespace(pid=61_001, returncode=None)
        self.openbox = SimpleNamespace(pid=61_002, returncode=None)
        self.screen._procs = [self.xvfb, self.openbox]
        self.screen._xvfb = self.xvfb
        self.calls = []
        children = patch.dict(control.CHILDREN, {self.xvfb.pid: True, self.openbox.pid: True})
        children.start()
        self.addCleanup(children.stop)

    def retire(self, exits_on):
        def signal_group(pid, sig):
            self.calls.append(("signal", pid, sig))
            if sig in exits_on:
                control.CHILDREN.pop(pid, None)

        with patch.object(control, "_screen_browser_pids", return_value=[4242]) as find, \
             patch.object(control, "_stop_browsers", side_effect=lambda pids: self.calls.append(("browsers", pids))), \
             patch.object(control, "_signal_group", side_effect=signal_group), \
             patch.object(control, "_clear_display", side_effect=lambda number: self.calls.append(("clear", number))), \
             patch.object(control, "DESKTOP_STOP_GRACE_SEC", 0):
            self.screen.retire()
        find.assert_called_once_with("bot-one")
        self.assertIsNone(self.screen._xvfb)

    def test_browsers_close_before_the_desktop_then_the_display_is_freed(self):
        self.retire(exits_on={control.signal.SIGTERM})
        self.assertEqual(self.calls, [
            ("browsers", [4242]),
            ("signal", self.openbox.pid, control.signal.SIGTERM),
            ("signal", self.xvfb.pid, control.signal.SIGTERM),
            ("clear", 7),
        ])

    def test_the_display_refuses_egress_before_its_browsers_close(self):
        egress = Mock()
        egress.unbind.side_effect = lambda number: self.calls.append(("unbind", number))
        with patch.object(control, "EGRESS", egress):
            self.retire(exits_on={control.signal.SIGTERM})
        self.assertEqual(self.calls[:2], [("unbind", 7), ("browsers", [4242])])
        egress.bind.assert_not_called()

    def test_a_stuck_desktop_is_killed_and_a_live_server_keeps_its_lock(self):
        self.retire(exits_on={control.signal.SIGKILL})
        self.assertEqual(self.calls[-1], ("clear", 7))
        self.assertIn(("signal", self.xvfb.pid, control.signal.SIGKILL), self.calls)
        self.calls.clear()
        self.screen._procs = [self.xvfb]
        control.CHILDREN[self.xvfb.pid] = True
        self.retire(exits_on=set())
        self.assertIn(("signal", self.xvfb.pid, control.signal.SIGKILL), self.calls)
        self.assertNotIn(("clear", 7), self.calls)


def _post(path, body):
    """One POST through the request handler, as the server runs it: the status
    and the reply's raw bytes."""
    raw = json.dumps(body).encode()
    handler = object.__new__(control.Handler)
    handler.rfile = io.BytesIO(
        b"POST %s HTTP/1.0\r\nAuthorization: Bearer synthetic-control-test-token\r\n"
        b"Content-Length: %d\r\n\r\n%s" % (path.encode(), len(raw), raw)
    )
    handler.wfile = io.BytesIO()
    handler.client_address = ("127.0.0.1", 0)
    handler.handle_one_request()
    status = int(handler.wfile.getvalue().split(b" ", 2)[1])
    return status, handler.wfile.getvalue().split(b"\r\n\r\n", 1)[1]


class MaintenanceTests(unittest.TestCase):
    """POST /v1/restart and /v1/signout: every screen's desktop, or every
    browser's sign-ins, on the whole machine, with the home's files
    untouched. Browsers, desktop programs and displays are intercepted; the
    home is a temporary directory laid out like a machine with one named
    screen that has browsed."""

    # A chrome.cookies Cookie as the extension reports it.
    COOKIE = {
        "name": "session", "value": "synthetic", "domain": ".example.test", "hostOnly": False,
        "path": "/", "secure": True, "httpOnly": True, "sameSite": "lax", "session": False,
        "expirationDate": 4_102_444_800, "storeId": "0",
    }
    # Every browser quits, the profiles still there to be written; one that
    # outlasts the grace is killed.
    QUIT = [("stop browsers", [4242, 4243], True), ("kill", 4243, control.signal.SIGKILL, True)]
    DEFAULT_START = [("spawn", None, program) for program in ("xvfb", "openbox", "picom", "tint2")]

    def setUp(self):
        self.events = []
        pids = itertools.count(80_000)

        def spawn(screen, program, argv):
            self.events.append(("spawn", screen.id, program))
            proc = SimpleNamespace(pid=next(pids), returncode=None)
            screen._procs.append(proc)
            return proc

        for name, value in (
            ("_spawn", spawn),
            ("_wait_ready", lambda _screen: True),
            ("_run", lambda _screen, _argv: None),
        ):
            patcher = patch.object(control.Screen, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.home = Path(home.name)
        self.profile = self.home / ".config" / "chromium"
        self.keep = self.home / "Downloads" / "keep.txt"
        for relative in (
            ".config/chromium/Default/Cookies",
            ".config/chromium-screens/bot-a/Default/Cookies",
            ".cache/chromium/x",
            "Downloads/keep.txt",
        ):
            file = self.home / relative
            file.parent.mkdir(parents=True)
            file.write_text("synthetic")
        self.screens = control.Screens()
        self.addCleanup(self.screens.release)
        for name, value in (
            ("COMPOSITOR_SETTLE_SEC", 0),
            ("DESKTOP_STOP_GRACE_SEC", 0),
            ("HOME", str(self.home)),
            ("SCREENS", self.screens),
            ("EGRESS", Mock()),
            ("_signal_group", Mock()),
            ("_clear_display", lambda number: self.events.append(("clear", number))),
            ("_screen_browser_pids", lambda _screen_id: []),
            ("_browser_pids", lambda: [4242, 4243]),
            # Each stop and kill records whether the profiles are still there.
            ("_stop_browsers", lambda pids: self.events.append(("stop browsers", pids, self.profile.is_dir()))),
            # 4243 outlasts the grace.
            ("_alive", lambda pid: pid == 4243),
        ):
            patcher = patch.object(control, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        kill = patch.object(
            control.os, "kill",
            side_effect=lambda pid, sig: self.events.append(("kill", pid, sig, self.profile.is_dir())),
        )
        kill.start()
        self.addCleanup(kill.stop)

    def start(self, *screen_ids):
        """The default screen and these named ones up, as after their first
        requests, with the events of their starts dropped."""
        self.screens.default.ensure_started()
        for screen_id in screen_ids:
            self.screens.get(screen_id)
        self.screens.release()
        self.events.clear()

    def test_signout_quits_browsers_before_removing_every_profile_and_keeps_files(self):
        self.assertEqual(_post("/v1/signout", {}), (200, b'{"ok":true}'))
        self.assertEqual(self.events, self.QUIT)
        for name in control.BROWSER_PROFILE_DIRS:
            self.assertFalse((self.home / name).exists(), name)
        self.assertTrue((self.home / ".config").is_dir())
        self.assertEqual(self.keep.read_text(), "synthetic")

    def test_signout_with_only_the_default_screen_removes_its_profile_and_leaves_downloads(self):
        shutil.rmtree(self.home / ".config" / "chromium-screens")
        shutil.rmtree(self.home / ".cache")
        self.assertEqual(_post("/v1/signout", {}), (200, b'{"ok":true}'))
        self.assertFalse(self.profile.exists())
        self.assertEqual(sorted(entry.name for entry in self.home.iterdir()), [".config", "Downloads"])
        self.assertEqual(self.keep.read_text(), "synthetic")

    def test_signout_clears_the_bridge(self):
        peer = SimpleNamespace(
            id=1, usable=True,
            call=lambda op, cookies=None, timeout=None: [self.COOKIE] if op == "getAll" else None,
        )
        bridge = control.CookieBridge(lambda: [peer])
        bridge.tick()
        self.assertTrue(bridge._shared)
        self.assertIn(1, bridge._peers)
        with patch.object(control, "BRIDGE", bridge):
            self.assertEqual(_post("/v1/signout", {}), (200, b'{"ok":true}'))
        self.assertEqual((bridge._shared, bridge._tombstones, bridge._peers), ({}, {}, {}))

    def test_signout_leaves_a_planted_link_alone(self):
        # A link at the top is left alone; one inside a profile tree is
        # unlinked, never followed: Downloads survives both.
        shutil.rmtree(self.profile)
        self.profile.symlink_to(self.home / "Downloads")
        (self.home / ".config" / "chromium-screens" / "bot-b").symlink_to(self.home / "Downloads")
        self.assertEqual(_post("/v1/signout", {}), (200, b'{"ok":true}'))
        self.assertTrue(self.profile.is_symlink())
        self.assertEqual(self.keep.read_text(), "synthetic")
        self.assertFalse((self.home / ".config" / "chromium-screens").exists())
        self.assertFalse((self.home / ".cache" / "chromium").exists())

    def test_restart_retires_every_named_screen_then_restarts_the_default(self):
        self.start("bot-a", "bot-b")
        self.assertEqual(_post("/v1/restart", {}), (200, b'{"ok":true}'))
        # Browsers quit before any desktop; the named screens go down in
        # parallel (in either order); then the default screen comes back.
        self.assertEqual(self.events[:2], self.QUIT)
        self.assertEqual(
            sorted(self.events[2:6], key=repr),
            sorted([("stop browsers", [], True), ("clear", 2), ("stop browsers", [], True), ("clear", 3)], key=repr),
        )
        self.assertEqual(self.events[6:], [("clear", 1), *self.DEFAULT_START])
        self.assertEqual((self.screens._named, self.screens._retiring), ({}, set()))
        self.assertIsNotNone(self.screens.default._xvfb)
        # Files and profiles (the sign-ins) stay.
        self.assertTrue((self.home / ".config" / "chromium-screens" / "bot-a" / "Default" / "Cookies").is_file())
        self.assertEqual(self.keep.read_text(), "synthetic")
        # A named screen comes back on its next request, on a free display.
        self.assertEqual(self.screens.get("bot-a").display, ":2")

    def test_restart_takes_a_leased_screen_down_and_release_still_works(self):
        self.start()
        watching, done = threading.Event(), threading.Event()
        leased = []

        def stream():
            leased.append(self.screens.get("bot-a"))
            watching.set()
            done.wait(5)
            self.screens.release()

        viewer = threading.Thread(target=stream)
        viewer.start()
        self.addCleanup(viewer.join)
        self.addCleanup(done.set)
        self.assertTrue(watching.wait(5))
        self.events.clear()
        self.assertEqual(_post("/v1/restart", {}), (200, b'{"ok":true}'))
        self.assertIn(("clear", 2), self.events)
        self.assertIsNone(self.screens.find("bot-a"))
        self.assertIsNone(leased[0]._xvfb)
        done.set()
        viewer.join()
        self.assertEqual(leased[0].leases, 0)
        self.assertEqual(self.screens.get("bot-a").display, ":2")

    def test_restart_does_not_hold_the_lock_while_screens_retire(self):
        self.start("bot-a", "bot-b")
        # Both named retires are held in their threads until released.
        gate, release = threading.Barrier(3, timeout=5), threading.Event()

        def retire(screen):
            if screen.id is not None:
                gate.wait()
                release.wait(5)
            self.events.append(("retire", screen.id))

        with patch.object(control.Screen, "retire", retire):
            restart = threading.Thread(target=self.screens.restart)
            restart.start()
            self.addCleanup(restart.join)
            self.addCleanup(release.set)
            gate.wait()
            self.assertEqual(self.screens._retiring, {2, 3})
            arrived = []
            requester = threading.Thread(target=lambda: arrived.append(self.screens.get("bot-new")))
            requester.start()
            requester.join(5)
            # The lock was free while the screens retired, and the new screen
            # took no display still going down.
            self.assertFalse(requester.is_alive())
            self.assertEqual(arrived[0].display, ":4")
            self.assertEqual(self.screens.find("bot-new"), arrived[0])
            release.set()
            restart.join(5)
        self.assertFalse(restart.is_alive())
        self.assertEqual(self.screens._retiring, set())
        self.assertEqual(
            sorted((event for event in self.events if event[0] == "retire"), key=repr),
            [("retire", "bot-a"), ("retire", "bot-b"), ("retire", None)],
        )
        self.assertEqual(self.screens.get("bot-a").display, ":2")

    def test_restart_refuses_to_start_a_screen_it_retired_meanwhile(self):
        self.start()
        # A request took the screen (get, under the lock) but has not started
        # it yet when the restart swaps it out and retires it.
        with self.screens._lock:
            taken = self.screens._add("bot-a")
        self.assertEqual(_post("/v1/restart", {}), (200, b'{"ok":true}'))
        with self.assertRaises(control.ScreenError):
            taken.ensure_started()
        # Nothing of it runs on :2, which the next request gets afresh.
        self.assertIsNone(taken._xvfb)
        self.assertNotIn(("spawn", "bot-a", "xvfb"), self.events)
        fresh = self.screens.get("bot-a")
        self.assertIsNot(fresh, taken)
        self.assertEqual(fresh.display, ":2")
        self.assertIsNotNone(fresh._xvfb)

    def test_restart_and_signout_need_the_token(self):
        for path in ("/v1/restart", "/v1/signout"):
            with self.subTest(path=path):
                handler = object.__new__(control.Handler)
                handler.rfile = io.BytesIO(b"POST %s HTTP/1.0\r\nContent-Length: 2\r\n\r\n{}" % path.encode())
                handler.wfile = io.BytesIO()
                handler.client_address = ("127.0.0.1", 0)
                handler.handle_one_request()
                self.assertEqual(handler.wfile.getvalue().split(b" ", 2)[1], b"401")
        self.assertEqual(self.events, [])
        self.assertTrue(self.profile.is_dir())


class HandsOffTests(unittest.TestCase):
    """A run nobody watches keeps its hands off the owner's accounts. The
    browser's answers and the desktop's input are intercepted: each answer is
    (answered, origin), taken in order, the last one standing."""

    CLICK = {"type": "click", "x": 10, "y": 20}
    TYPE = {"type": "type", "text": "sample text"}
    REFUSED = {"error": "hands_off", "performed": 0}

    def setUp(self):
        inject = patch.object(control, "_xdotool")
        self.inject = inject.start()
        self.addCleanup(inject.stop)
        self.screen = SimpleNamespace(
            id="bot-one",
            display=":7",
            input_lock=threading.Lock(),
            env={"DISPLAY": ":7", "HUSH_SCREEN": "bot-one"},
            broadcast=Mock(),
        )
        self.answers = [(True, None)]
        self.asked = []
        self.browser = True
        # The human check the screen's browser reports (pushed, never asked
        # for): the real accessor answers None with no peers, so the patch
        # pins it and counts the reads.
        self.challenge = None

        def active_origin(screen_id):
            self.asked.append(screen_id)
            return self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]

        for target, name, value in (
            (control, "screen_for", lambda _body: self.screen),
            (control.BRIDGE_SERVER, "active_origin", active_origin),
            (control, "_screen_has_browser", lambda _screen: self.browser),
        ):
            patcher = patch.object(target, name, side_effect=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.object(
            control.BRIDGE_SERVER, "challenge", side_effect=lambda _screen_id: self.challenge
        )
        self.challenge_read = patcher.start()
        self.addCleanup(patcher.stop)

    def site(self, origin):
        self.answers[:] = [(True, origin)]

    def act(self, actions, unattended=True, holder=None):
        body = {"screen": "bot-one", "actions": actions}
        if unattended is not None:
            body["unattended"] = unattended
        if holder is not None:
            body["holder"] = holder
        status, reply = _post("/v1/act", body)
        return status, json.loads(reply)

    def test_clicking_typing_and_keys_on_the_owners_accounts_are_refused(self):
        actions = (
            self.CLICK,
            {**self.CLICK, "button": "right", "double": True},
            self.TYPE,
            {"type": "key", "keys": "Return"},
            {"type": "key", "keys": "ctrl+l"},
            # Each key of the action must only leave or reload the page.
            {"type": "key", "keys": "ctrl+t Return"},
        )
        for origin in ("https://x.com", "https://www.reddit.com", "https://mail.google.com"):
            for action in actions:
                with self.subTest(origin=origin, action=action):
                    self.site(origin)
                    self.assertEqual(self.act([action]), (409, self.REFUSED))
        # On the networks the owner posts on from this screen, a watched run
        # is refused the same way.
        for origin in (
            "https://x.com",
            "https://www.linkedin.com",
            "https://www.reddit.com",
            "https://twitter.com",
        ):
            for action in actions:
                for unattended in (None, False):
                    with self.subTest(origin=origin, action=action, unattended=unattended):
                        self.site(origin)
                        self.assertEqual(self.act([action], unattended), (409, self.REFUSED))
        self.inject.assert_not_called()
        self.assertEqual(set(self.asked), {"bot-one"})

    def test_a_watched_run_keeps_the_rest_of_the_gated_sites(self):
        # Mail, GitHub and the other gated sites take a watched run's clicks
        # and typing as before. The browser is asked for the site each time:
        # nothing else tells these from the posting networks.
        for origin in ("https://mail.google.com", "https://github.com", "https://news.ycombinator.com"):
            for unattended in (None, False):
                with self.subTest(origin=origin, unattended=unattended):
                    self.site(origin)
                    self.assertEqual(
                        self.act([self.CLICK, self.TYPE, {"type": "key", "keys": "Return"}], unattended),
                        (200, {"ok": True}),
                    )
        self.assertEqual(self.inject.call_count, 18)
        self.assertEqual(self.asked, ["bot-one"] * 18)

    def test_reading_and_leaving_still_work_there(self):
        self.site("https://x.com")
        free = [
            {"type": "move", "x": 1, "y": 2},
            {"type": "scroll", "x": 1, "y": 2, "direction": "down"},
            {"type": "wait", "ms": 1},
        ]
        # Compared without case, as far as xdotool's names allow.
        keys = ["ctrl+t", "ctrl+w", "alt+Left", "F5", "ctrl+r", "Escape", "ctrl+T", "ctrl+R"]
        actions = [*free, *({"type": "key", "keys": key} for key in keys)]
        self.assertEqual(self.act(actions), (200, {"ok": True}))
        # Every input but the wait reached the desktop.
        self.assertEqual(self.inject.call_count, len(actions) - 1)
        # Moves, scrolls and waits never ask the browser.
        self.assertEqual(len(self.asked), len(keys))

    def test_a_tab_without_a_site_and_other_sites_take_input(self):
        for origin in (None, "https://example.com", "https://www.example.com:8443"):
            with self.subTest(origin=origin):
                self.site(origin)
                self.assertEqual(
                    self.act([self.CLICK, self.TYPE, {"type": "key", "keys": "Return"}]),
                    (200, {"ok": True}),
                )
        self.assertEqual(self.inject.call_count, 9)

    def test_subdomains_and_www_are_covered_and_lookalikes_are_not(self):
        for origin in (
            "https://x.com",
            "https://www.x.com",
            "https://mobile.x.com",
            "http://twitter.com",
            "https://old.reddit.com",
            "https://WWW.LinkedIn.com",
            "https://www.mail.google.com",
            "https://x.com:443",
            "https://x.com.",
            "https://news.ycombinator.com",
            # No host to judge: treated as theirs.
            "https://:443",
        ):
            with self.subTest(origin=origin):
                self.assertTrue(control.hands_off_host(origin))
        for origin in (
            "https://notx.com",
            "https://x.com.example.com",
            "https://google.com",
            "https://www.google.com",
            "https://ycombinator.com",
            "https://example.com",
            "https://myreddit.com",
        ):
            with self.subTest(origin=origin):
                self.assertFalse(control.hands_off_host(origin))

    def test_the_new_hosts_are_covered(self):
        for origin in (
            "https://publish.buffer.com",
            "https://app.hubspot.com",
            "https://myteam.slack.com",
            "https://outlook.office365.com",
            "https://outlook.cloud.microsoft",
            "https://web.whatsapp.com",
            "https://github.com",
            "https://mysite.wordpress.com",
            "https://admin.shopify.com",
            "https://mail.proton.me",
        ):
            with self.subTest(origin=origin):
                self.assertTrue(control.hands_off_host(origin))
        for origin in (
            # Reading resources, parents of a gated host and storefronts.
            "https://hubspot.com",
            "https://blog.hubspot.com",
            "https://telegram.org",
            "https://proton.me",
            "https://myshop.myshopify.com",
            "https://cloud.microsoft",
        ):
            with self.subTest(origin=origin):
                self.assertFalse(control.hands_off_host(origin))
        self.assertEqual(len(control.HANDS_OFF_HOSTS), 38)

    def test_owner_only_hosts_are_gated_hosts(self):
        self.assertEqual(
            control.OWNER_ONLY_HOSTS, {"x.com", "twitter.com", "linkedin.com", "reddit.com"}
        )
        self.assertLessEqual(control.OWNER_ONLY_HOSTS, control.HANDS_OFF_HOSTS)
        # Subdomains and "www." count there as on the full list; the rest of
        # the full list does not.
        for origin in (
            "https://www.linkedin.com",
            "https://old.reddit.com",
            "https://mobile.twitter.com",
            "https://x.com:443",
            # No host to judge: treated as theirs.
            "https://:443",
        ):
            with self.subTest(origin=origin):
                self.assertTrue(control.hands_off_host(origin, control.OWNER_ONLY_HOSTS))
        for origin in (
            "https://mail.google.com",
            "https://github.com",
            "https://news.ycombinator.com",
            "https://notx.com",
            "https://example.com",
        ):
            with self.subTest(origin=origin):
                self.assertFalse(control.hands_off_host(origin, control.OWNER_ONLY_HOSTS))

    def test_the_app_mirrors_this_list(self):
        # The reverse of core's computer-tools.test.ts: either suite fails
        # when one side moves. Non-greedy, so the capture stops at the
        # array's own `];`.
        tools = Path(__file__).resolve().parents[2] / "packages/core/src/computer-tools.ts"
        match = re.search(r"HANDS_OFF_HOSTS: readonly string\[\] = \[([\s\S]*?)\];", tools.read_text())
        self.assertIsNotNone(match)
        hosts = re.findall(r'"([^"]+)"', match.group(1))
        self.assertEqual(len(hosts), len(control.HANDS_OFF_HOSTS))
        self.assertEqual(set(hosts), set(control.HANDS_OFF_HOSTS))

    def test_a_human_check_refuses_the_bots_input_at_its_index(self):
        report = {"kind": "cloudflare", "origin": "https://example.test"}
        refused = {"error": "challenge", "challenge": report, "performed": 0}
        self.challenge = report
        self.site("https://example.com")
        # Attended: the check holds the bot whatever the site.
        self.assertEqual(self.act([self.CLICK, self.TYPE], False), (409, refused))
        self.inject.assert_not_called()
        self.assertEqual(self.asked, [])
        # The contract's "none": moves, waits and the keys that only leave a
        # page wait for the owner too.
        for action in (
            {"type": "move", "x": 1, "y": 2},
            {"type": "wait", "ms": 1},
            {"type": "key", "keys": "ctrl+w"},
            {"type": "key", "keys": "Escape"},
        ):
            with self.subTest(action=action):
                self.assertEqual(self.act([action], False), (409, refused))
        self.inject.assert_not_called()
        # Unattended on an open site: the check, not the gate, answers.
        status, reply = _post(
            "/v1/act", {"screen": "bot-one", "actions": [self.CLICK], "unattended": True}
        )
        self.assertEqual((status, json.loads(reply)), (409, refused))
        # Nothing on the wire beyond the report's own origin.
        self.assertNotIn(b"example.com", reply)
        self.assertEqual(self.asked, [])
        self.screen.broadcast.wake.assert_called()
        # On the owner's own account too the check answers first, before the
        # gate asks the browser for the site.
        self.site("https://x.com")
        self.assertEqual(self.act([self.CLICK]), (409, refused))
        self.assertEqual(self.asked, [])
        # A check that comes up mid-batch refuses at its index: the input
        # before it ran (on an open site; x.com would refuse it first).
        self.site("https://example.com")
        self.challenge_read.side_effect = [None, report]
        self.assertEqual(self.act([self.CLICK, self.TYPE], False), (409, {**refused, "performed": 1}))
        self.assertEqual(self.inject.call_count, 1)

    def test_owner_input_passes_a_human_check_and_never_asks_the_site(self):
        self.challenge = {"kind": "cloudflare", "origin": "https://example.test"}
        self.site("https://x.com")
        # The owner's takeover: no challenge read, no gate, no browser call.
        self.assertEqual(self.act([self.CLICK, self.TYPE], None, holder="owner"), (200, {"ok": True}))
        self.assertEqual(self.act([self.CLICK], False, holder="owner"), (200, {"ok": True}))
        self.assertEqual(self.inject.call_count, 3)
        self.assertEqual(self.asked, [])
        self.assertEqual(self.challenge_read.call_count, 0)
        invalid = (400, {"error": "invalid holder"})
        self.assertEqual(self.act([self.CLICK], True, holder="owner"), invalid)
        self.assertEqual(self.act([self.CLICK], None, holder="bot"), invalid)
        self.assertEqual(self.act([self.CLICK], None, holder=True), invalid)
        self.assertEqual(self.inject.call_count, 3)

    def test_the_profile_directories_are_no_bots_files(self):
        # HOME is the image's /home/hush; on a host whose /home is a firmlink
        # (macOS) realpath leaves it, so the test gives the server a real home.
        with tempfile.TemporaryDirectory() as tmp:
            home = os.path.realpath(tmp)
            with patch.object(control, "HOME", home), \
                 patch.object(control, "PROFILE_DIR", home + "/.config/chromium"):
                for path in (
                    ".config/chromium",
                    ".config/chromium/Default/Cookies",
                    ".config/chromium-screens/bot-one",
                    "./.config/../.config/chromium-screens/x",
                    # The prefix is deliberate: any chromium* sibling too.
                    ".config/chromiumx",
                ):
                    with self.subTest(path=path):
                        with self.assertRaises(control.RequestError) as caught:
                            control.resolve_home_path(path)
                        self.assertEqual(str(caught.exception), "path is a browser profile")
                self.assertEqual(control.resolve_home_path(".config"), home + "/.config")
                self.assertEqual(control.resolve_home_path("smoke/hello.txt"), home + "/smoke/hello.txt")
                # Every file route, attended and unattended, with no path in
                # the reply. realpath covers symlinks, not hard links: a
                # link made from the shell is reachable (README).
                refused = {"error": "path is a browser profile"}
                for route in ("/v1/fs/read", "/v1/fs/write", "/v1/fs/list"):
                    for unattended in (None, False, True):
                        with self.subTest(route=route, unattended=unattended):
                            body = {"path": ".config/chromium-screens/bot-one", "content": "x"}
                            if unattended is not None:
                                body["unattended"] = unattended
                            status, reply = _post(route, body)
                            self.assertEqual((status, json.loads(reply)), (400, refused))
                            self.assertNotIn(b"chromium", reply)

    def test_a_browser_that_does_not_answer_is_refused(self):
        self.answers[:] = [(False, None)]
        self.assertEqual(self.act([self.TYPE]), (409, self.REFUSED))
        self.assertEqual(self.act([self.CLICK]), (409, self.REFUSED))
        # A watched run too: the posting networks cannot be told apart.
        self.assertEqual(self.act([self.CLICK], False), (409, self.REFUSED))
        # Pointing and reading need no answer.
        self.assertEqual(self.act([{"type": "move", "x": 1, "y": 2}]), (200, {"ok": True}))
        # With no browser on the screen at all, no site can take the input:
        # the bot can open the browser from the dock.
        self.browser = False
        self.assertEqual(self.act([self.CLICK]), (200, {"ok": True}))
        self.assertEqual(self.act([self.CLICK], False), (200, {"ok": True}))
        self.assertEqual(self.inject.call_count, 3)

    def test_a_site_that_changes_mid_batch_refuses_at_its_index(self):
        self.answers[:] = [
            (True, "https://example.com"),
            (True, "https://example.com"),
            (True, "https://x.com"),
        ]
        actions = [self.CLICK, self.TYPE, self.TYPE, {"type": "key", "keys": "Return"}]
        self.assertEqual(self.act(actions), (409, {"error": "hands_off", "performed": 2}))
        self.assertEqual(self.inject.call_count, 2)
        self.assertEqual(len(self.asked), 3)
        self.screen.broadcast.wake.assert_called()

    def test_attended_input_asks_the_browser_only_for_the_posting_networks(self):
        # A watched run's click or type asks the browser for the site, the
        # only way to tell the posting networks apart; off them it passes.
        self.site("https://example.test")
        for unattended in (None, False):
            with self.subTest(unattended=unattended):
                self.assertEqual(self.act([self.CLICK, self.TYPE], unattended), (200, {"ok": True}))
        self.assertEqual(self.inject.call_count, 4)
        self.assertEqual(self.asked, ["bot-one"] * 4)
        # On x.com it asks and is refused; pointing, reading and leaving pass.
        self.site("https://x.com")
        for unattended in (None, False):
            with self.subTest(unattended=unattended):
                self.assertEqual(self.act([self.CLICK, self.TYPE], unattended), (409, self.REFUSED))
        self.assertEqual(self.inject.call_count, 4)
        free = [
            {"type": "move", "x": 1, "y": 2},
            {"type": "scroll", "x": 1, "y": 2, "direction": "down"},
            {"type": "wait", "ms": 1},
            {"type": "key", "keys": "ctrl+w"},
        ]
        self.assertEqual(self.act(free, False), (200, {"ok": True}))
        self.assertEqual(self.inject.call_count, 7)
        # Two refusals and the leave key asked; moves, scrolls and waits never.
        self.assertEqual(len(self.asked), 7)

    def test_unattended_is_a_flag(self):
        for value in ("true", 1, None):
            with self.subTest(value=value):
                body = {"actions": [self.CLICK], "unattended": value}
                for path in ("/v1/act", "/v1/shell"):
                    status, reply = _post(path, {**body, "command": "true"})
                    self.assertEqual((status, json.loads(reply)), (400, {"error": "invalid unattended"}))
        self.inject.assert_not_called()

    def test_the_refusal_carries_no_site(self):
        self.site("https://mail.google.com")
        status, reply = _post("/v1/act", {"actions": [self.TYPE], "unattended": True})
        self.assertEqual(status, 409)
        self.assertEqual(reply, b'{"error":"hands_off","performed":0}')
        self.assertNotIn(b"google", reply)

    def test_observe_says_this_machine_keeps_hands_off(self):
        with patch.object(control, "grab_screen", return_value=Image.new("RGB", (64, 40))), \
             patch.object(control.BRIDGE_SERVER, "challenge", return_value=None):
            result = control.handle_observe({"screen": "bot-one"})
        self.assertIs(result["handsOff"], True)
        self.assertEqual(self.asked, [])

    def shell_env(self, body):
        """The environment /v1/shell runs `body`'s command with; the command
        itself is never run."""
        seen = {}
        real = subprocess.Popen

        def popen(argv, **kwargs):
            seen.update(argv=argv, env=kwargs["env"])
            return real(["true"], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                        stdin=subprocess.DEVNULL)

        self.screen.env = {
            "DISPLAY": ":7",
            "XAUTHORITY": "/tmp/sample-xauthority",
            "HUSH_SCREEN": "bot-one",
            "HOME": "/home/hush",
            "PATH": "/usr/local/bin:/usr/bin:/bin",
        }
        with patch.object(control.subprocess, "Popen", side_effect=popen):
            status, reply = _post("/v1/shell", {"command": "sample-command", **body})
        self.assertEqual((status, json.loads(reply)["exitCode"]), (200, 0))
        self.assertEqual(seen["argv"], ["bash", "-lc", "sample-command"])
        return seen["env"]

    def test_an_unattended_shell_has_no_way_to_the_screen(self):
        env = self.shell_env({"unattended": True})
        for name in ("DISPLAY", "XAUTHORITY", "HUSH_SCREEN"):
            self.assertNotIn(name, env)
        self.assertEqual(env, {"HOME": "/home/hush", "PATH": "/usr/local/bin:/usr/bin:/bin"})
        self.assertNotIn(os.path.dirname(control.XDOTOOL), env["PATH"].split(":"))
        # An attended shell still opens GUI programs on its screen.
        self.assertEqual(self.shell_env({})["DISPLAY"], ":7")
        self.assertEqual(self.shell_env({"unattended": False})["HUSH_SCREEN"], "bot-one")


class HandsOffMachineTests(unittest.TestCase):
    """Where the machine itself keeps a run nobody watches off the screen."""

    def test_xdotool_lives_off_path_and_only_the_server_calls_it(self):
        self.assertEqual(control.XDOTOOL, "/opt/hush/libexec/xdotool")
        dockerfile = Path(__file__).with_name("Dockerfile").read_text()
        self.assertIn("mv /usr/bin/xdotool /opt/hush/libexec/xdotool", dockerfile)
        # The image never puts it back on a PATH.
        self.assertNotIn("PATH=", dockerfile)
        self.assertIn("/opt/hush/libexec/xdotool", Path(__file__).with_name("start.sh").read_text())
        result = SimpleNamespace(returncode=0)
        with patch.object(control.subprocess, "run", return_value=result) as run:
            control._xdotool(["key", "Return"], {"DISPLAY": ":7"})
        self.assertEqual(run.call_args.args[0], [control.XDOTOOL, "key", "Return"])
        self.assertNotIn('"xdotool"', Path(__file__).with_name("control.py").read_text())

    def test_install_script_is_the_images_one_install_step(self):
        # A text test: it holds the two callers (the Dockerfile and the E2B
        # template) to one script; `docker build` and smoke's "chromium policy
        # installed" prove the script works.
        dockerfile = Path(__file__).with_name("Dockerfile").read_text()
        self.assertIn("COPY start.sh install.sh /opt/hush/", dockerfile)
        self.assertIn("bash /opt/hush/install.sh", dockerfile)
        self.assertNotIn("cp -r /opt/hush/desktop/extension", dockerfile)
        script = Path(__file__).with_name("install.sh").read_text()
        self.assertIn("set -euo pipefail", script)
        self.assertIn("/opt/hush/desktop/extension/manifest.json", script)
        for destination in (
            "/etc/chromium.d/90-hush",
            "/etc/chromium/policies/managed/hush.json",
            "/etc/chromium/native-messaging-hosts/com.hush.cookies.json",
            "/usr/share/chromium/extensions/hush",
        ):
            self.assertIn(destination, script)

    def test_a_screen_has_a_browser_when_a_chromium_carries_its_display_or_id(self):
        environs = {
            "/proc/11/environ": b"DISPLAY=:1\0HOME=/home/hush",
            "/proc/13/environ": b"DISPLAY=:2\0HUSH_SCREEN=bot-two",
        }

        def read(path, _mode):
            if path not in environs:
                raise FileNotFoundError(path)
            return io.BytesIO(environs[path])

        has = control._screen_has_browser
        with patch.object(control, "_browser_pids", return_value=[11, 12, 13]), \
             patch.object(control, "open", side_effect=read, create=True):
            self.assertTrue(has(SimpleNamespace(id=None, display=":1")))
            self.assertTrue(has(SimpleNamespace(id="bot-two", display=":2")))
            self.assertTrue(has(SimpleNamespace(id="bot-two", display=":9")))
            self.assertFalse(has(SimpleNamespace(id="bot-three", display=":3")))
            self.assertFalse(has(SimpleNamespace(id=None, display=":12")))
        # Unsure is yes.
        with patch.object(control, "_browser_pids", side_effect=OSError("synthetic")):
            self.assertTrue(has(SimpleNamespace(id="bot-three", display=":3")))


class EgressTests(unittest.TestCase):
    """POST /v1/egress, the boot, and the flag 90-hush routes browsers by;
    listeners, browsers and desktop programs are intercepted (egress.py has
    its own tests)."""

    LOGIN = {
        "host": "34.19.49.85",
        "port": 443,
        "fingerprint": "ab" * 32,
        "username": "machine-1",
        "password": "cd" * 32,
    }
    LINK = {"username": "link:00000000-0000-4000-8000-000000000001", "password": "ef" * 32}
    OTHER_LINK = {"username": "link:00000000-0000-4000-8000-000000000002", "password": "12" * 32}
    STOPPED = [
        # The flag is up before any browser closes, so a relaunch is proxied;
        # one that outlasts the grace is killed.
        ("stop browsers", [4242, 4243], True),
        ("kill", 4243, control.signal.SIGKILL),
    ]

    def setUp(self):
        self.events = []
        pids = itertools.count(70_000)

        def spawn(screen, program, argv):
            self.events.append(("spawn", screen.id, program))
            proc = SimpleNamespace(pid=next(pids), returncode=None)
            screen._procs.append(proc)
            return proc

        for name, value in (
            ("_spawn", spawn),
            ("_wait_ready", lambda _screen: True),
            ("_run", lambda _screen, _argv: None),
        ):
            patcher = patch.object(control.Screen, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)
        self.flag = self.work / ".hush-egress" / "on"
        # Listening on no display: start() still runs, binding nothing.
        self.egress = Egress(())
        self.addCleanup(self.egress.stop)
        for name, value in (
            ("COMPOSITOR_SETTLE_SEC", 0),
            ("EGRESS", self.egress),
            ("EGRESS_FLAG", str(self.flag)),
            ("EGRESS_ON", threading.Event()),
            ("EGRESS_AT_BOOT", False),
            ("_screen_browser_pids", lambda _screen_id: []),
            ("_browser_pids", lambda: [4242, 4243]),
            ("_stop_browsers", lambda pids: self.events.append(("stop browsers", pids, self.flag.is_file()))),
            # 4243 outlasts the grace.
            ("_alive", lambda pid: pid == 4243),
        ):
            patcher = patch.object(control, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        kill = patch.object(control.os, "kill", side_effect=lambda pid, sig: self.events.append(("kill", pid, sig)))
        kill.start()
        self.addCleanup(kill.stop)

    def test_the_login_is_strict_and_never_echoed(self):
        invalid = [
            {},
            {**self.LOGIN, "screen": "bot-one"},
            {k: v for k, v in self.LOGIN.items() if k != "username"},
            {**self.LOGIN, "host": "bad host"},
            {**self.LOGIN, "host": "999.0.0.1"},
            {**self.LOGIN, "port": 0},
            {**self.LOGIN, "port": "443"},
            {**self.LOGIN, "fingerprint": "AB" * 32},
            {**self.LOGIN, "username": "machine/1"},
            {**self.LOGIN, "password": "secret-but-not-hex"},
        ]
        for body in invalid:
            with self.subTest(keys=sorted(body)):
                status, reply = _post("/v1/egress", body)
                self.assertEqual((status, json.loads(reply)), (400, {"error": "invalid egress"}))
        self.assertIsNone(self.egress._config)
        self.assertFalse(self.flag.exists())
        self.assertEqual(self.events, [])
        self.assertEqual(_post("/v1/egress", self.LOGIN), (200, b'{"ok":true}'))
        self.assertEqual(self.egress._config.username, "machine-1")

    def test_hush_egress_never_reaches_a_child_and_no_screen_env_routes_a_browser(self):
        module, left = _load_control("test_control_egress", HUSH_EGRESS="1")
        self.assertTrue(module.EGRESS_AT_BOOT)
        self.assertNotIn("HUSH_EGRESS", left)
        self.assertNotIn("HUSH_EGRESS", module.BASE_ENV)
        for value in ("0", "true", ""):
            module, _ = _load_control("test_control_egress_off", HUSH_EGRESS=value)
            self.assertFalse(module.EGRESS_AT_BOOT)
        # The flag and a browser's display route it (90-hush), not its environment.
        for screen in (module.SCREENS.default, module.Screen("bot-one", 7)):
            self.assertEqual([name for name in screen.env if name.startswith("HUSH_EGRESS")], [])

    def test_the_first_login_turns_egress_on_and_closes_open_browsers_once(self):
        screens = control.Screens()
        screens.get(None)
        screens.get("bot-one")
        screens.release()
        envs = [dict(screen.env) for screen in screens.all()]
        self.events.clear()
        for _ in range(2):
            self.assertEqual(_post("/v1/egress", self.LOGIN), (200, b'{"ok":true}'))
        self.assertEqual(self.events, self.STOPPED)
        self.assertTrue(self.flag.is_file())
        # The listeners are up; the desktops (docks, terminals) carry on as they were.
        self.assertFalse(self.egress.start())
        self.assertEqual([dict(screen.env) for screen in screens.all()], envs)

    def test_a_login_that_fails_partway_is_completed_by_the_next(self):
        blocker = self.work / "not-a-directory"
        blocker.touch()
        failures = [
            # The listeners do not start; the flag cannot be written; the
            # browsers cannot be listed; they cannot be stopped.
            patch.object(self.egress, "start", side_effect=control.EgressError("egress failed to start")),
            patch.object(control, "EGRESS_FLAG", str(blocker / "on")),
            patch.object(control, "_browser_pids", side_effect=OSError("synthetic listing failure")),
            patch.object(control, "_stop_browsers", side_effect=OSError("synthetic stop failure")),
        ]
        for failure in failures:
            with failure:
                status, reply = _post("/v1/egress", self.LOGIN)
            self.assertEqual((status, json.loads(reply)), (500, {"error": "internal error"}))
        self.assertEqual(self.events, [])
        for _ in range(2):
            self.assertEqual(_post("/v1/egress", self.LOGIN), (200, b'{"ok":true}'))
        self.assertEqual(self.events, self.STOPPED)

    def test_egress_on_from_boot_leaves_later_browsers_alone(self):
        with patch.object(control, "EGRESS_AT_BOOT", True):
            control.boot_egress()
        # Before any desktop; a browser outliving an earlier server closes too.
        self.assertEqual(self.events, self.STOPPED)
        self.assertFalse(self.egress.start())
        self.events.clear()
        for _ in range(2):
            self.assertEqual(_post("/v1/egress", self.LOGIN), (200, b'{"ok":true}'))
        self.assertEqual(self.events, [])
        self.assertEqual(self.egress._config.host, "34.19.49.85")

    def test_a_boot_without_egress_clears_an_earlier_boots_flag(self):
        self.flag.parent.mkdir()
        self.flag.touch()
        for _ in range(2):
            control.boot_egress()
            self.assertFalse(self.flag.exists())
        self.assertEqual(self.events, [])
        self.assertTrue(self.egress.start())

    def test_a_removed_flag_comes_back(self):
        self.assertEqual(_post("/v1/egress", self.LOGIN), (200, b'{"ok":true}'))
        # A bot's shell removes it (they share a uid)...
        self.flag.unlink()
        control.keep_egress_flag()
        self.assertTrue(self.flag.is_file())
        # ...and the API's next login puts it back too.
        self.flag.unlink()
        self.assertEqual(_post("/v1/egress", self.LOGIN), (200, b'{"ok":true}'))
        self.assertTrue(self.flag.is_file())

    def test_the_watchdog_leaves_the_flag_alone_while_egress_is_off(self):
        control.keep_egress_flag()
        self.assertFalse(self.flag.exists())

    def test_routes_are_strict_and_never_echoed(self):
        route = {"screen": "bot-one", **self.LINK}
        invalid = [
            {},
            {"routes": None},
            {"routes": {}},
            {"routes": route},
            {"routes": [route], "screen": "bot-one"},
            {"routes": [route], **self.LOGIN},
            {"routes": [self.LOGIN]},
            {"routes": [route, "bot-two"]},
            {"routes": [{**route, "host": "34.19.49.85"}]},
            {"routes": [{k: v for k, v in route.items() if k != "screen"}]},
            {"routes": [{k: v for k, v in route.items() if k != "password"}]},
            {"routes": [{**route, "screen": ""}]},
            {"routes": [{**route, "screen": "../bot-one"}]},
            {"routes": [{**route, "screen": 7}]},
            # A machine's login is never a route.
            {"routes": [{**route, "username": "machine-1"}]},
            {"routes": [{**route, "username": "link:bot-one"}]},
            {"routes": [{**route, "username": route["username"] + "\n"}]},
            {"routes": [{**route, "password": "secret-but-not-hex"}]},
            {"routes": [{**route, "password": route["password"].upper()}]},
            {"routes": [route, {**route, "username": "link:00000000-0000-4000-8000-000000000002"}]},
            {"routes": [{**route, "screen": f"bot-{n}"} for n in range(control.MAX_EGRESS_ROUTES + 1)]},
        ]
        with patch.object(control.SCREENS, "get") as get:
            for body in invalid:
                with self.subTest(body=json.dumps(body)[:80]):
                    status, reply = _post("/v1/egress/routes", body)
                    self.assertEqual((status, json.loads(reply)), (400, {"error": "invalid egress"}))
            self.assertEqual(self.egress._routes, {})
            self.assertFalse(self.flag.exists())
            self.assertEqual(self.events, [])
            full = [{**route, "screen": f"bot-{n}"} for n in range(control.MAX_EGRESS_ROUTES)]
            self.assertEqual(_post("/v1/egress/routes", {"routes": full}), (200, b'{"ok":true}'))
            # Only named: no screen is created or started for a route.
            get.assert_not_called()
        self.assertEqual(len(self.egress._routes), control.MAX_EGRESS_ROUTES)
        self.assertEqual(self.egress._routes["bot-0"].username, self.LINK["username"])
        # The machine's login is untouched.
        self.assertIsNone(self.egress._config)

    def test_routes_cover_every_bot_and_task_session_not_only_the_displays(self):
        # The API routes each of the owner's bots and task sessions, on a
        # display or not: (20 bots + the assistant) x (1 + 20 sessions).
        every = [{"screen": f"bot-{n}", **self.LINK} for n in range(21 * 21)]
        self.assertGreater(len(every), 1 + control.MAX_SCREENS)
        self.assertEqual(_post("/v1/egress/routes", {"routes": every}), (200, b'{"ok":true}'))
        self.assertEqual(len(self.egress._routes), 21 * 21)
        self.assertGreaterEqual(control.MAX_EGRESS_ROUTES, 21 * 21)

    def test_routes_replace_the_table_and_turn_egress_on_only_when_there_are_some(self):
        self.assertEqual(_post("/v1/egress/routes", {"routes": []}), (200, b'{"ok":true}'))
        self.assertFalse(self.flag.exists())
        self.assertEqual(self.events, [])
        self.assertFalse(control.EGRESS_ON.is_set())
        both = [{"screen": "bot-one", **self.LINK}, {"screen": "bot-two", **self.OTHER_LINK}]
        self.assertEqual(_post("/v1/egress/routes", {"routes": both}), (200, b'{"ok":true}'))
        self.assertEqual(self.events, self.STOPPED)
        self.assertTrue(self.flag.is_file())
        self.assertEqual(
            {screen: route.username for screen, route in self.egress._routes.items()},
            {"bot-one": self.LINK["username"], "bot-two": self.OTHER_LINK["username"]},
        )
        self.assertEqual(_post("/v1/egress/routes", {"routes": both[1:]}), (200, b'{"ok":true}'))
        self.assertEqual(list(self.egress._routes), ["bot-two"])
        # No screen named is the default screen, as everywhere else.
        default = [{"screen": None, **self.LINK}]
        self.assertEqual(_post("/v1/egress/routes", {"routes": default}), (200, b'{"ok":true}'))
        self.assertEqual(list(self.egress._routes), [None])
        # Emptied, egress stays on: every screen goes back to the machine's login.
        self.assertEqual(_post("/v1/egress/routes", {"routes": []}), (200, b'{"ok":true}'))
        self.assertEqual(self.egress._routes, {})
        self.assertTrue(self.flag.is_file())
        self.assertEqual(self.events, self.STOPPED)

    def test_a_boot_without_egress_never_fails_on_what_is_left_in_tmp(self):
        # A directory where the flag was, and a flag that cannot be removed.
        self.flag.mkdir(parents=True)
        control.boot_egress()
        self.flag.rmdir()
        self.flag.touch()
        self.flag.parent.chmod(0o555)
        self.addCleanup(self.flag.parent.chmod, 0o755)
        control.boot_egress()
        self.assertEqual(self.events, [])


class ChromiumEgressFlagTests(unittest.TestCase):
    """desktop/etc/chromium.d/90-hush as Debian's wrapper sources it: the
    proxy follows control.py's flag and the browser's display, whatever else
    its environment holds."""

    WEBRTC = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
    BYPASS = "--proxy-bypass-list=<-loopback>"

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.flag = Path(work.name) / ".hush-egress" / "on"
        script = Path(__file__).with_name("desktop").joinpath("etc", "chromium.d", "90-hush").read_text()
        self.assertIn(control.EGRESS_FLAG, script)
        self.script = Path(work.name) / "90-hush"
        self.script.write_text(script.replace(control.EGRESS_FLAG, str(self.flag)))
        self.always = self.source()

    def source(self, display=None, **env):
        """CHROMIUM_FLAGS for a browser started with only this environment
        (no HUSH_* unless given)."""
        env = {"PATH": "/usr/bin:/bin", "HOME": "/home/hush", **env}
        if display is not None:
            env["DISPLAY"] = display
        result = subprocess.run(
            ["sh", "-c", '. "$1"; printf %s "$CHROMIUM_FLAGS"', "sh", str(self.script)],
            env=env, capture_output=True, text=True, timeout=10, check=True,
        )
        return result.stdout.split()

    def flags(self, display=None, **env):
        """What 90-hush adds beyond the flags every browser gets."""
        return [flag for flag in self.source(display, **env) if flag not in self.always]

    def turn_on(self):
        self.flag.parent.mkdir()
        self.flag.touch()

    def test_with_egress_on_every_screen_display_names_its_own_listener(self):
        self.turn_on()
        numbers = range(control.DEFAULT_DISPLAY, control.DEFAULT_DISPLAY + 1 + control.MAX_SCREENS)
        self.assertEqual((numbers[0], numbers[-1]), (1, 21))
        for number in numbers:
            for display in (f":{number}", f":{number}.0"):
                with self.subTest(display=display):
                    port = control.EGRESS.port(number)
                    self.assertEqual(self.flags(display),
                                     [f"--proxy-server=socks5://127.0.0.1:{port}", self.BYPASS, self.WEBRTC])
        # Whatever an old environment says.
        self.assertEqual(
            self.flags(":2", HUSH_EGRESS_PORT="1"),
            [f"--proxy-server=socks5://127.0.0.1:{BASE_PORT + 2}", self.BYPASS, self.WEBRTC],
        )

    def test_anything_but_a_screen_display_adds_nothing(self):
        self.turn_on()
        self.assertEqual(self.flags(), [])
        for display in ("", ":0", ":22", ":01", ":2.", ":2.x", ":2.0.0", ":.0", ":", "2",
                        "localhost:2", "unix:2", ":2 --x", ":2.0 --x", ":2;x", ":1$(x)"):
            with self.subTest(display=display):
                self.assertEqual(self.flags(display), [])

    def test_with_egress_off_nothing_is_added(self):
        for env in ({}, {"HUSH_EGRESS_PORT": str(BASE_PORT + 2)}):
            with self.subTest(env=env):
                self.assertEqual(self.flags(":2", **env), [])

    def test_only_a_regular_file_turns_it_on(self):
        self.flag.mkdir(parents=True)
        self.assertEqual(self.flags(":2"), [])


if __name__ == "__main__":
    unittest.main()
