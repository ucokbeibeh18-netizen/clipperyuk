#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "setup.sh supports Ubuntu Linux only." >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "apt-get was not found. Run this script on Ubuntu Linux." >&2
  exit 1
fi

missing_packages=()
if ! command -v ffmpeg >/dev/null 2>&1; then
  missing_packages+=(ffmpeg)
fi
if ! command -v curl >/dev/null 2>&1; then
  missing_packages+=(curl)
fi
if [[ ! -f /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf ]]; then
  missing_packages+=(fonts-dejavu-core)
fi

if ((${#missing_packages[@]})); then
  echo "Installing required system packages: ${missing_packages[*]}..."
  sudo -A apt-get update
  sudo -A apt-get install -y "${missing_packages[@]}"
fi

if ! command -v yt-dlp >/dev/null 2>&1; then
  install_dir="${HOME}/.local/bin"
  mkdir -p "$install_dir"
  echo "Installing the latest yt-dlp binary into ${install_dir}..."
  curl --fail --location --retry 3 \
    https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
    --output "${install_dir}/yt-dlp"
  chmod 0755 "${install_dir}/yt-dlp"
  export PATH="${install_dir}:${PATH}"
fi

mkdir -p workspace/downloads workspace/clips workspace/temp workspace/assets workspace/rendered

echo "Environment is ready."
echo "ffmpeg: $(ffmpeg -version | head -n 1)"
echo "yt-dlp: $(yt-dlp --version)"
