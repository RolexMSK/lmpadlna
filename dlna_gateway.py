#!/usr/bin/env python3
"""Lampa DLNA Gateway — мини-сервер между плагином Lampa и DLNA/UPnP MediaServer.

Зачем он нужен:
  * MiniDLNA (и большинство DLNA-серверов) не отдаёт CORS-заголовки, поэтому
    браузерный плагин не может напрямую читать ответы ContentDirectory;
  * шлюз превращает SOAP/XML DLNA в простой JSON, доступный с CORS.

Запуск:
    python dlna_gateway.py --port 8099

Зависимости: только стандартная библиотека Python 3.9+.
"""

import argparse
import datetime
import html
import http.client
import http.server
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as xml_escape

VERSION = "1.2.0"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# Универсальный шлюз не знает заранее адрес DLNA-сервера пользователя.
# Укажите его через --dlna http://<host>:8200 или переменную DLNA_SERVER.
DEFAULT_DLNA = os.environ.get("DLNA_SERVER", "")
USER_AGENT = "LampaDLNA/1.0 (gateway)"
# Не используем системные HTTP-прокси: запросы идут в локальную сеть.
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

DEVICE_TTL = 300.0
DEVICE_CACHE = {}
DEVICE_LOCK = threading.Lock()
REQUEST_TIMEOUT = 15
SSDP_ADDRESS = "239.255.255.250"
SSDP_PORT = 1900
SUBTITLE_CACHE_DIR = os.path.join(BASE_DIR, "subtitles")
SUBTITLE_MEMORY_CACHE = {}
SUBTITLE_CACHE_LOCK = threading.Lock()


class ApiError(Exception):
    def __init__(self, status, message, details=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.details = details


def local_name(tag):
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def normalize_server(raw):
    raw = (raw or "").strip()
    if not raw:
        raise ApiError(400, "Не указан адрес DLNA-сервера")
    if "://" not in raw:
        raw = "http://" + raw
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ApiError(400, "Адрес DLNA-сервера должен начинаться с http:// или https://")
    if parsed.query or parsed.fragment:
        raise ApiError(400, "В адресе DLNA-сервера не должно быть параметров")
    return raw.rstrip("/")


def http_request(url, data=None, headers=None, timeout=REQUEST_TIMEOUT, max_bytes=64 * 1024 * 1024):
    """Простой HTTP-запрос без прокси. Возвращает (bytes, final_url, headers)."""
    request_headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if headers:
        request_headers.update(headers)

    request = urllib.request.Request(url, data=data, headers=request_headers)

    try:
        with OPENER.open(request, timeout=timeout) as response:
            raw = response.read(max_bytes + 1)
            if len(raw) > max_bytes:
                raise ApiError(502, "Ответ DLNA-сервера слишком большой")
            return raw, response.geturl(), dict(response.headers.items())
    except urllib.error.HTTPError as error:
        try:
            body = error.read(8192).decode("utf-8", "replace")
        except Exception:
            body = ""
        raise ApiError(502, "DLNA-сервер ответил HTTP %s" % error.code, body or str(error))
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError, http.client.HTTPException) as error:
        reason = getattr(error, "reason", None) or error
        raise ApiError(502, "Не удалось связаться с DLNA-сервером: %s" % reason)


def parse_device_description(raw, description_url):
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as error:
        raise ApiError(502, "DLNA-сервер вернул некорректное описание устройства: %s" % error)

    fields = {}
    wanted = ("friendlyName", "manufacturer", "modelName", "modelNumber", "modelDescription", "UDN", "deviceType")
    for element in root.iter():
        name = local_name(element.tag)
        if name in wanted and name not in fields and element.text and element.text.strip():
            fields[name] = element.text.strip()

    services = []
    for element in root.iter():
        if local_name(element.tag) != "service":
            continue
        service = {}
        for child in element:
            service[local_name(child.tag)] = (child.text or "").strip()
        services.append(service)

    content = None
    for service in services:
        if "ContentDirectory" in service.get("serviceType", ""):
            content = service
            break

    if not content or not content.get("serviceType") or not content.get("controlURL"):
        raise ApiError(502, "На этом устройстве не найдена служба ContentDirectory — это не DLNA-сервер видео")

    return {
        "url": description_url,
        "friendlyName": fields.get("friendlyName", "DLNA-сервер"),
        "manufacturer": fields.get("manufacturer", ""),
        "modelName": fields.get("modelName", ""),
        "modelNumber": fields.get("modelNumber", ""),
        "modelDescription": fields.get("modelDescription", ""),
        "udn": fields.get("UDN", ""),
        "serviceType": content["serviceType"],
        "controlURL": urllib.parse.urljoin(description_url, content["controlURL"]),
        "scpdURL": urllib.parse.urljoin(description_url, content.get("SCPDURL", "")),
    }


def resolve_device(server):
    """Находит описание DLNA-устройства по базовому URL (или URL rootDesc.xml)."""
    base = normalize_server(server)
    now = time.time()

    with DEVICE_LOCK:
        cached = DEVICE_CACHE.get(base)
        if cached and now - cached.get("_time", 0) < DEVICE_TTL:
            return cached

    description_urls = []
    if base.lower().endswith(".xml"):
        description_urls.append(base)
        root_url = urllib.parse.urlsplit(base)
        base_root = urllib.parse.urlunsplit((root_url.scheme, root_url.netloc, "", "", ""))
    else:
        base_root = base
        description_urls.extend([
            base + "/rootDesc.xml",
            base + "/description.xml",
            base + "/DeviceDescription.xml",
            base + "/devicedesc.xml",
            base + "/upnp/desc.xml",
        ])
        # Некоторые устройства отдают описание по корню.
        description_urls.append(base + "/")

    device = None
    last_error = None
    for description_url in description_urls:
        try:
            raw, final_url, _ = http_request(description_url, timeout=6, max_bytes=2 * 1024 * 1024)
            candidate = parse_device_description(raw, final_url)
            candidate["baseURL"] = base_root.rstrip("/")
            candidate["descriptionURL"] = final_url
            device = candidate
            break
        except ApiError as error:
            last_error = error
        except Exception as error:  # некорректный XML на одном из адресов — пробуем следующий
            last_error = ApiError(502, "Некорректное описание DLNA-устройства: %s" % error)

    if not device:
        message = "DLNA-сервер не найден по адресу %s" % base
        if last_error:
            message += " (%s)" % last_error.message
        raise ApiError(502, message)

    device["_time"] = now
    with DEVICE_LOCK:
        DEVICE_CACHE[base] = device
    return device


def device_public(device):
    return {key: value for key, value in device.items() if not key.startswith("_")}


def build_ssdp_search(target, mx=1):
    return (
        "M-SEARCH * HTTP/1.1\r\n"
        "HOST: %s:%s\r\n"
        'MAN: "ssdp:discover"\r\n'
        "MX: %s\r\n"
        "ST: %s\r\n"
        "USER-AGENT: %s UPnP/1.1\r\n"
        "\r\n"
    ) % (SSDP_ADDRESS, SSDP_PORT, mx, target, USER_AGENT)


def parse_ssdp_headers(payload):
    try:
        text = payload.decode("latin-1", "replace")
    except Exception:
        return {}
    lines = text.replace("\r\n", "\n").split("\n")
    if not lines or "HTTP/" not in lines[0]:
        return {}
    headers = {}
    for line in lines[1:]:
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        headers[key.strip().upper()] = value.strip()
    return headers


def discover_dlna(timeout=3.0):
    """SSDP M-SEARCH по UDP: находит DLNA MediaServer'ы в локальной сети.

    Возвращает только устройства, у которых реально есть ContentDirectory
    (JSON-описание уже проверено через resolve_device).
    """
    timeout = max(0.5, min(float(timeout), 10.0))
    started = time.monotonic()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    devices = {}
    seen_locations = set()
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(0.25)
        sock.bind(("", 0))

        targets = [
            "urn:schemas-upnp-org:device:MediaServer:1",
            "ssdp:all",
        ]
        messages = [build_ssdp_search(target, 1) for target in targets]

        def send_searches():
            for message in messages:
                try:
                    sock.sendto(message.encode("ascii"), (SSDP_ADDRESS, SSDP_PORT))
                except OSError:
                    pass

        send_searches()
        next_send = time.monotonic() + 0.8
        sent_twice = False

        while time.monotonic() - started < timeout:
            if not sent_twice and time.monotonic() >= next_send:
                send_searches()
                sent_twice = True
            try:
                payload, address = sock.recvfrom(65535)
            except socket.timeout:
                continue
            except OSError:
                break

            headers = parse_ssdp_headers(payload)
            location = headers.get("LOCATION", "")
            if not location or location in seen_locations:
                continue
            seen_locations.add(location)

            try:
                device = resolve_device(location)
            except ApiError:
                continue

            public = device_public(device)
            public["discovery"] = "ssdp"
            public["location"] = location
            public["ssdpServer"] = headers.get("SERVER", "")
            public["sourceIp"] = address[0]

            key = device.get("udn") or device.get("baseURL") or location
            devices[key] = public
    finally:
        sock.close()

    result = sorted(
        devices.values(),
        key=lambda item: (item.get("friendlyName", "").lower(), item.get("baseURL", "")),
    )
    return {
        "ok": True,
        "devices": result,
        "count": len(result),
        "elapsedMs": int((time.monotonic() - started) * 1000),
    }


def call_soap(device, action, arguments):
    service_type = device["serviceType"]
    parts = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">',
        '<s:Body><u:%s xmlns:u="%s">' % (action, xml_escape(service_type)),
    ]
    for key, value in arguments.items():
        parts.append("<%s>%s</%s>" % (key, xml_escape(str(value)), key))
    parts.append("</u:%s></s:Body></s:Envelope>" % action)
    payload = "".join(parts).encode("utf-8")

    try:
        raw, _, _ = http_request(
            device["controlURL"],
            data=payload,
            headers={
                "Content-Type": 'text/xml; charset="utf-8"',
                "SOAPACTION": '"%s#%s"' % (service_type, action),
            },
            timeout=25,
            max_bytes=96 * 1024 * 1024,
        )
    except ApiError as error:
        # DLNA-серверы часто сообщают об ошибке через HTTP 500 + SOAP Fault.
        message = error.message
        detail = error.details or ""
        match = re.search(r"<errorCode>\s*(\d+)\s*</errorCode>", detail)
        if match:
            description = re.search(r"<errorDescription>\s*(.*?)\s*</errorDescription>", detail, re.S)
            message = "DLNA-сервер вернул ошибку %s" % match.group(1)
            if description:
                message += ": " + html.unescape(description.group(1)).strip()
        raise ApiError(error.status, message, error.details)

    try:
        root = ET.fromstring(raw)
    except ET.ParseError as error:
        raise ApiError(502, "DLNA-сервер вернул некорректный SOAP-ответ: %s" % error)

    result = {}
    for element in root.iter():
        if local_name(element.tag) == "UPnPError":
            code = "?"
            description = ""
            for child in element:
                if local_name(child.tag) == "errorCode":
                    code = child.text or "?"
                if local_name(child.tag) == "errorDescription":
                    description = child.text or ""
            raise ApiError(502, "DLNA-сервер вернул ошибку %s: %s" % (code, description))

        if local_name(element.tag) in ("BrowseResponse", "SearchResponse"):
            for child in element:
                result[local_name(child.tag)] = child.text or ""

    return result


def parse_duration_seconds(value):
    if not value:
        return None
    try:
        parts = [float(part) for part in str(value).split(":")]
    except (ValueError, TypeError):
        return None
    total = 0.0
    for part in parts:
        total = total * 60.0 + part
    return round(total, 3)


def parse_date_timestamp(value):
    """MiniDLNA в Browse отдаёт ISO-дату, а в Search — MM/DD/YYYY HH:MM:SS."""
    if not value:
        return None
    text = str(value).strip()
    formats = (
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%m/%d/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
        "%Y-%m-%d",
    )
    for fmt in formats:
        try:
            parsed = datetime.datetime.strptime(text[:19], fmt)
            return int(parsed.timestamp())
        except ValueError:
            continue
    return None


def to_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def parse_protocol_info(protocol_info):
    """http-get:*:video/mp4:DLNA.ORG_PN=... -> (mime, dlnaProfile)."""
    parts = (protocol_info or "").split(":", 3)
    content_format = parts[2] if len(parts) > 2 else ""
    mime = content_format.split(";", 1)[0].strip().lower()
    profile = ""
    if len(parts) > 3:
        for token in parts[3].split(";"):
            if token.startswith("DLNA.ORG_PN="):
                profile = token.split("=", 1)[1]
    return mime, profile


def parse_resource(element, base_url):
    attrs = element.attrib
    protocol_info = attrs.get("protocolInfo", "")
    mime, dlna_profile = parse_protocol_info(protocol_info)
    width = height = None
    resolution = attrs.get("resolution", "")
    if "x" in resolution.lower():
        try:
            width, height = [int(part) for part in resolution.lower().split("x", 1)]
        except ValueError:
            width = height = None
    url = (element.text or "").strip()
    if url:
        url = urllib.parse.urljoin(base_url, url)
    return {
        "url": url,
        "protocolInfo": protocol_info,
        "mime": mime,
        "dlnaProfile": dlna_profile,
        "size": to_int(attrs.get("size")),
        "durationSeconds": parse_duration_seconds(attrs.get("duration")),
        "bitrate": to_int(attrs.get("bitrate")),
        "resolution": resolution,
        "width": width,
        "height": height,
        "sampleFrequency": to_int(attrs.get("sampleFrequency")),
        "channels": to_int(attrs.get("nrAudioChannels")),
    }


def resource_score(resource):
    """Чем больше, тем лучше. Для видео важнее разрешение, затем битрейт/размер."""
    mime = (resource.get("mime") or "").lower()
    if not resource.get("url"):
        return -1
    score = 0
    if mime.startswith("video/"):
        score += 10 ** 15
    if resource.get("width") and resource.get("height"):
        score += resource["width"] * resource["height"] * 1000
    score += (resource.get("bitrate") or 0)
    score += min(resource.get("size") or 0, 10 ** 13) // 1000
    return score


def detect_kind(is_container, upnp_class, resources):
    if is_container:
        return "folder"
    upnp_class = upnp_class or ""
    if "videoItem" in upnp_class:
        return "video"
    if "audioItem" in upnp_class or "musicTrack" in upnp_class:
        return "audio"
    if "imageItem" in upnp_class or "photo" in upnp_class:
        return "image"
    for resource in resources:
        mime = resource.get("mime") or ""
        if mime.startswith("video/"):
            return "video"
        if mime.startswith("audio/"):
            return "audio"
        if mime.startswith("image/"):
            return "image"
    return "other"


def parse_didl(xml_text, base_url):
    if not xml_text or not xml_text.strip():
        return []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as error:
        raise ApiError(502, "DLNA-сервер вернул некорректный список файлов: %s" % error)

    items = []
    for element in root:
        tag = local_name(element.tag)
        if tag not in ("item", "container"):
            continue
        is_container = tag == "container"
        item = {
            "id": element.get("id", ""),
            "parentId": element.get("parentID", ""),
            "refId": element.get("refID", ""),
            "isContainer": is_container,
            "restricted": element.get("restricted", ""),
            "title": "",
            "upnpClass": "",
            "resources": [],
            "childCount": to_int(element.get("childCount")),
            "searchable": element.get("searchable", ""),
        }
        for child in element:
            name = local_name(child.tag)
            text = (child.text or "").strip()
            if name == "res":
                item["resources"].append(parse_resource(child, base_url))
            elif name == "title":
                item["title"] = text
            elif name == "class":
                item["upnpClass"] = text
            elif name in ("date", "artist", "album", "genre", "description", "creator", "publisher"):
                if text:
                    item[name] = text
                    if name == "date":
                        item["dateTimestamp"] = parse_date_timestamp(text)
            elif name == "albumArtURI":
                if text:
                    item["albumArtURI"] = urllib.parse.urljoin(base_url, text)
            elif name in ("originalTrackNumber", "episodeNumber"):
                item[name] = to_int(text)
            elif name == "childCount":
                item["childCount"] = to_int(text)

        item["kind"] = detect_kind(is_container, item["upnpClass"], item["resources"])
        if item["resources"]:
            best = max(item["resources"], key=resource_score)
            item["bestResource"] = best
            # Дублируем основные поля лучшего ресурса наверх — плагину так проще.
            for source, target in (
                ("durationSeconds", "durationSeconds"),
                ("size", "size"),
                ("bitrate", "bitrate"),
                ("resolution", "resolution"),
                ("width", "width"),
                ("height", "height"),
                ("mime", "mime"),
            ):
                item[target] = best.get(source)
            item["url"] = best.get("url")
        items.append(item)
    return items


def browse(server, object_id, start=0, count=200, media_filter="video"):
    device = resolve_device(server)
    start = max(0, int(start))
    count = max(1, min(int(count), 1000))
    response = call_soap(device, "Browse", {
        "ObjectID": object_id,
        "BrowseFlag": "BrowseDirectChildren",
        "Filter": "*",
        "StartingIndex": start,
        "RequestedCount": count,
        "SortCriteria": "",
    })
    items = parse_didl(response.get("Result", ""), device["baseURL"])
    if media_filter in ("video", "audio", "image"):
        items = [item for item in items if item["isContainer"] or item["kind"] == media_filter]
    return {
        "ok": True,
        "device": device_public(device),
        "objectId": object_id,
        "total": to_int(response.get("TotalMatches")) or 0,
        "returned": to_int(response.get("NumberReturned")) or 0,
        "updateId": to_int(response.get("UpdateID")),
        "items": items,
    }


def search_videos(server, query="", container_id="0", limit=500):
    device = resolve_device(server)
    query = (query or "").strip()
    if len(query) > 200:
        raise ApiError(400, "Слишком длинный поисковый запрос")

    criteria = 'upnp:class derivedfrom "object.item.videoItem"'
    if query:
        escaped = query.replace("\\", "\\\\").replace('"', '\\"')
        criteria += ' and dc:title contains "%s"' % escaped

    # Забираем всё (в домашней библиотеке видео обычно немного), чтобы убрать
    # дубликаты, которые MiniDLNA возвращает из виртуальных папок.
    collected = []
    start = 0
    total = None
    while True:
        response = call_soap(device, "Search", {
            "ContainerID": container_id or "0",
            "SearchCriteria": criteria,
            "Filter": "*",
            "StartingIndex": start,
            "RequestedCount": min(500, max(1, limit - len(collected))),
            "SortCriteria": "",
        })
        batch = parse_didl(response.get("Result", ""), device["baseURL"])
        collected.extend(batch)
        total = to_int(response.get("TotalMatches")) or 0
        start += len(batch)
        if not batch or start >= total or len(collected) >= limit:
            break

    unique = []
    seen = set()
    for item in collected:
        key = item.get("url") or (item.get("title", ""), item.get("size"))
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)

    return {
        "ok": True,
        "device": device_public(device),
        "query": query,
        "total": len(unique),
        "rawTotal": total,
        "items": unique[:limit],
    }


def find_executable(explicit, names):
    if explicit:
        path = os.path.abspath(explicit)
        if os.path.isfile(path):
            return path
        return None
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    return None


def probe_media(server, url, ffprobe_path):
    """Технические характеристики файла через ffprobe (если он установлен)."""
    if not ffprobe_path:
        raise ApiError(503, "ffprobe не найден на машине, где запущен шлюз")
    device = resolve_device(server)
    allowed_host = urllib.parse.urlsplit(device["controlURL"]).hostname
    target = urllib.parse.urlsplit(url)
    if target.scheme not in ("http", "https") or target.hostname not in (allowed_host, "localhost", "127.0.0.1"):
        raise ApiError(400, "Можно проверять только файлы с этого DLNA-сервера")

    command = [
        ffprobe_path, "-v", "error", "-show_format", "-show_streams",
        "-of", "json", "-user_agent", USER_AGENT, url,
    ]
    try:
        process = subprocess.run(command, capture_output=True, timeout=40, check=False)
    except subprocess.TimeoutExpired:
        raise ApiError(504, "ffprobe не успел проанализировать файл")
    if process.returncode != 0:
        text = process.stderr.decode("utf-8", "replace")[:800]
        raise ApiError(502, "ffprobe не смог прочитать файл: %s" % text)

    try:
        data = json.loads(process.stdout.decode("utf-8", "replace"))
    except ValueError:
        raise ApiError(502, "ffprobe вернул некорректный ответ")

    fmt = data.get("format", {})
    info = {
        "format": fmt.get("format_name"),
        "durationSeconds": float(fmt["duration"]) if fmt.get("duration") else None,
        "size": to_int(fmt.get("size")),
        "bitrate": to_int(fmt.get("bit_rate")),
        "tags": fmt.get("tags") or {},
        "video": [],
        "audio": [],
        "subtitles": [],
    }
    for stream in data.get("streams", []):
        kind = stream.get("codec_type")
        tags = stream.get("tags") or {}
        if kind == "video":
            entry = {
                "index": stream.get("index"),
                "codec": stream.get("codec_name"),
                "profile": stream.get("profile"),
                "width": stream.get("width"),
                "height": stream.get("height"),
                "pixFmt": stream.get("pix_fmt"),
                "colorPrimaries": stream.get("color_primaries"),
                "colorTransfer": stream.get("color_transfer"),
                "colorSpace": stream.get("color_space"),
                "colorRange": stream.get("color_range"),
                "fps": stream.get("avg_frame_rate") or stream.get("r_frame_rate"),
                "bitrate": to_int(stream.get("bit_rate")),
                "sideDataTypes": [item.get("side_data_type") for item in stream.get("side_data_list", [])],
                "tags": tags,
            }
            info["video"].append(entry)
        elif kind == "audio":
            info["audio"].append({
                "index": stream.get("index"),
                "codec": stream.get("codec_name"),
                "profile": stream.get("profile"),
                "channels": stream.get("channels"),
                "channelLayout": stream.get("channel_layout"),
                "sampleRate": to_int(stream.get("sample_rate")),
                "bitrate": to_int(stream.get("bit_rate")),
                "language": tags.get("language", ""),
                "title": tags.get("title", ""),
            })
        elif kind == "subtitle":
            info["subtitles"].append({
                "index": stream.get("index"),
                "codec": stream.get("codec_name"),
                "language": tags.get("language", ""),
                "title": tags.get("title", ""),
            })
    return {"ok": True, "probe": info}


def safe_cache_name(value):
    value = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(value or ""))
    return value.strip("._") or "media"


def subtitle_cache_key(url):
    """Имя кэша субтитров для ресурса: /MediaItems/933.mkv -> 933."""
    path = urllib.parse.urlsplit(url).path
    return safe_cache_name(os.path.splitext(os.path.basename(path))[0])


def normalize_webvtt(text):
    """Принимает SRT или WebVTT и возвращает валидный UTF-8 WebVTT."""
    text = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    if text.startswith("WEBVTT"):
        return text
    lines = text.split("\n")
    output = ["WEBVTT", ""]
    for line in lines:
        if "-->" in line:
            # В SRT доли секунды отделяются запятой, в WebVTT — точкой.
            line = re.sub(r"(\d{1,2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", line)
        output.append(line)
    return "\n".join(output).rstrip() + "\n"


def extract_subtitle(server, url, stream_index, ffmpeg_path):
    """Отдаёт встроенную текстовую дорожку субтитров в формате WebVTT.

    Сначала ищет заранее извлечённый файл в subtitles/<id>/<stream>.srt
    (или .vtt), затем извлекает через ffmpeg и кладёт результат в кэш.
    """
    device = resolve_device(server)
    allowed_host = urllib.parse.urlsplit(device["controlURL"]).hostname
    target = urllib.parse.urlsplit(url)
    if target.scheme not in ("http", "https") or target.hostname not in (allowed_host, "localhost", "127.0.0.1"):
        raise ApiError(400, "Можно читать субтитры только у файлов с этого DLNA-сервера")
    if stream_index is None or stream_index < 0:
        raise ApiError(400, "Неверный индекс дорожки субтитров")

    key = "%s|%s|%s" % (device["controlURL"], url, stream_index)
    with SUBTITLE_CACHE_LOCK:
        memory = SUBTITLE_MEMORY_CACHE.get(key)
    if memory:
        return memory

    cache_dir = os.path.join(SUBTITLE_CACHE_DIR, subtitle_cache_key(url))
    cache_path = os.path.join(cache_dir, "%s.srt" % stream_index)
    cached = None
    for candidate in (cache_path, os.path.join(cache_dir, "%s.vtt" % stream_index)):
        if os.path.isfile(candidate):
            try:
                with open(candidate, "rb") as cache_file:
                    cached = cache_file.read()
                break
            except OSError:
                cached = None

    if cached is None:
        if not ffmpeg_path:
            raise ApiError(503, "ffmpeg не найден на машине, где запущен шлюз")
        command = [
            ffmpeg_path, "-v", "error", "-nostdin", "-i", url,
            "-map", "0:%s" % stream_index, "-c:s", "webvtt", "-f", "webvtt", "pipe:1",
        ]
        try:
            process = subprocess.run(command, capture_output=True, timeout=180, check=False)
        except subprocess.TimeoutExpired:
            raise ApiError(504, "ffmpeg не успел извлечь субтитры из файла")
        if process.returncode != 0 or not process.stdout.strip():
            error_text = process.stderr.decode("utf-8", "replace").strip()[:600]
            raise ApiError(502, "ffmpeg не смог извлечь субтитры: %s" % (error_text or "пустой результат"))
        cached = normalize_webvtt(process.stdout.decode("utf-8", "replace")).encode("utf-8")
        try:
            os.makedirs(cache_dir, exist_ok=True)
            with open(os.path.join(cache_dir, "%s.vtt" % stream_index), "wb") as cache_file:
                cache_file.write(cached)
        except OSError:
            # Кэш на диске необязателен: главное — отдать субтитры сейчас.
            pass
    else:
        cached = normalize_webvtt(cached.decode("utf-8", "replace")).encode("utf-8")

    with SUBTITLE_CACHE_LOCK:
        SUBTITLE_MEMORY_CACHE[key] = cached
    return cached


INDEX_HTML = """<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Lampa DLNA Gateway</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#111827;color:#e5e7eb;padding:2rem;max-width:56rem;margin:auto}code{background:#1f2937;padding:.15rem .35rem;border-radius:.25rem}a{color:#7dd3fc}pre{background:#1f2937;padding:1rem;border-radius:.5rem;overflow:auto}</style></head>
<body><h1>Lampa DLNA Gateway</h1>
<p>Шлюз работает. Добавьте плагин в Lampa по адресу <code>http://__HOST__:__PORT__/plugin.js</code>.</p>
<pre>GET  /api/health?server=http://192.168.13.222:8200
GET  /api/browse?server=http://192.168.13.222:8200&amp;id=0
GET  /api/search_videos?server=http://192.168.13.222:8200&amp;q=Watchmen
GET  /api/probe?server=http://192.168.13.222:8200&amp;url=...
GET  /api/subtitle?server=http://192.168.13.222:8200&amp;url=...&amp;index=6
GET  /api/discover — поиск DLNA-серверов через SSDP (без параметров)</pre>
<p>Адрес DLNA-сервера по умолчанию: <code>__DLNA__</code></p></body></html>"""


class GatewayHandler(http.server.BaseHTTPRequestHandler):
    server_version = "LampaDLNAGateway/" + VERSION
    protocol_version = "HTTP/1.1"
    server_config = {"dlna": DEFAULT_DLNA, "ffprobe": None, "ffmpeg": None}

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Requested-With")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_cors_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_file(self, path):
        try:
            with open(path, "rb") as file:
                body = file.read()
        except OSError:
            self.send_json(404, {"ok": False, "error": "Файл не найден"})
            return
        content_type = "application/javascript; charset=utf-8" if path.endswith(".js") else "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_cors_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_bytes(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_cors_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        params = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        def param(name, default=None):
            values = params.get(name)
            return values[0] if values else default

        try:
            if path == "/plugin.js":
                self.send_file(os.path.join(BASE_DIR, "plugin.js"))
                return

            if path in ("/", "/index.html"):
                host = self.headers.get("Host") or ("localhost:%s" % self.server.server_port)
                body = INDEX_HTML.replace("__HOST__", host.split(":")[0]).replace("__PORT__", str(self.server.server_port)).replace("__DLNA__", html.escape(self.server_config["dlna"]))
                data = body.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_cors_headers()
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/health":
                payload = {
                    "ok": True,
                    "name": "lampa-dlna-gateway",
                    "version": VERSION,
                    "defaultServer": self.server_config["dlna"],
                    "ffprobe": bool(self.server_config.get("ffprobe")),
                    "ffmpeg": bool(self.server_config.get("ffmpeg")),
                }
                server = param("server") or self.server_config["dlna"]
                try:
                    device = resolve_device(server)
                    payload["device"] = device_public(device)
                except ApiError as error:
                    payload["device"] = None
                    payload["deviceError"] = error.message
                self.send_json(200, payload)
                return

            server = param("server") or self.server_config["dlna"]

            if path == "/api/discover":
                timeout = param("timeout", "3") or "3"
                try:
                    timeout_value = float(timeout)
                except ValueError:
                    timeout_value = 3.0
                self.send_json(200, discover_dlna(timeout_value))
                return

            if path == "/api/browse":
                result = browse(
                    server,
                    param("id", "0") or "0",
                    to_int(param("start")) or 0,
                    to_int(param("count")) or 200,
                    param("media", "video") or "video",
                )
                self.send_json(200, result)
                return

            if path in ("/api/search", "/api/search_videos"):
                query = param("q", param("query", "")) or ""
                result = search_videos(server, query, param("container", "0") or "0", to_int(param("limit")) or 500)
                self.send_json(200, result)
                return

            if path == "/api/probe":
                url = param("url", "")
                if not url:
                    raise ApiError(400, "Не указан url файла")
                result = probe_media(server, url, self.server_config.get("ffprobe"))
                self.send_json(200, result)
                return

            if path == "/api/subtitle":
                url = param("url", "")
                if not url:
                    raise ApiError(400, "Не указан url файла")
                stream_index = to_int(param("index"))
                subtitle = extract_subtitle(server, url, stream_index, self.server_config.get("ffmpeg"))
                self.send_bytes(subtitle, "text/vtt; charset=utf-8")
                return

            if path == "/favicon.ico":
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            raise ApiError(404, "Неизвестный адрес: %s" % path)

        except ApiError as error:
            self.send_json(error.status, {"ok": False, "error": error.message})
        except Exception as error:
            self.log_message("internal error: %r", error)
            self.send_json(500, {"ok": False, "error": "Внутренняя ошибка шлюза: %s" % error})

    def do_POST(self):
        # В API пока нет POST-методов; отвечаем понятной ошибкой JSON.
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path.startswith("/api/"):
            self.send_json(405, {"ok": False, "error": "Метод POST не поддерживается"})
        else:
            self.send_json(404, {"ok": False, "error": "Не найдено"})


class GatewayServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    parser = argparse.ArgumentParser(description="Шлюз между Lampa и DLNA/UPnP MediaServer")
    parser.add_argument("--host", default="0.0.0.0", help="Интерфейс (по умолчанию 0.0.0.0 — доступ из локальной сети)")
    parser.add_argument("--port", type=int, default=8099, help="Порт (по умолчанию 8099)")
    parser.add_argument("--dlna", default=DEFAULT_DLNA, help="Адрес DLNA-сервера по умолчанию")
    parser.add_argument("--ffprobe", default=os.environ.get("FFPROBE_PATH"), help="Путь к ffprobe (необязательно)")
    parser.add_argument("--ffmpeg", default=os.environ.get("FFMPEG_PATH"), help="Путь к ffmpeg (необязательно)")
    args = parser.parse_args()

    # Проверяем DLNA заранее, чтобы сразу показать понятную ошибку в консоли.
    try:
        device = resolve_device(args.dlna)
        print("DLNA-сервер: %s (%s)" % (device["friendlyName"], device["modelName"] or device["url"]))
    except ApiError as error:
        print("Предупреждение: %s" % error.message)

    ffprobe = find_executable(args.ffprobe, ["ffprobe"])
    ffmpeg = find_executable(args.ffmpeg, ["ffmpeg"])
    GatewayHandler.server_config["dlna"] = args.dlna
    GatewayHandler.server_config["ffprobe"] = ffprobe
    GatewayHandler.server_config["ffmpeg"] = ffmpeg

    server = GatewayServer((args.host, args.port), GatewayHandler)
    print("Lampa DLNA Gateway %s" % VERSION)
    print("  Плагин: http://localhost:%s/plugin.js" % args.port)
    if args.host in ("0.0.0.0", ""):
        for address in local_ipv4_addresses():
            print("  Для ТВ: http://%s:%s/plugin.js" % (address, args.port))
    print("  ffprobe: %s" % (ffprobe or "не найден (технические характеристики файлов будут недоступны)"))
    print("  ffmpeg:  %s" % (ffmpeg or "не найден (извлечение субтитров будет недоступно)"))
    print("  Ctrl+C — остановить.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nСервер остановлен.")
    finally:
        server.server_close()


def local_ipv4_addresses():
    addresses = set()
    try:
        for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addresses.add(item[4][0])
    except OSError:
        pass
    return sorted(address for address in addresses if not address.startswith("127."))


if __name__ == "__main__":
    main()
