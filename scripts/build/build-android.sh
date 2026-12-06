#!/usr/bin/env bash
# 构建 Android 安装包（默认 arm64 release + 调试证书签名），供 Git Bash 直接执行。
#
#   bash scripts/build/build-android.sh                 # arm64 release，签名出测试包
#   bash scripts/build/build-android.sh --debug         # arm64 debug 包
#   bash scripts/build/build-android.sh --target all    # 全架构（不传 --target）
#   bash scripts/build/build-android.sh --install       # 构建完顺便 adb install -r
#   bash scripts/build/build-android.sh --unsigned      # 只出未签名包
#
# 依赖：pnpm、cargo/rustup、Android SDK（ANDROID_HOME / ANDROID_SDK_ROOT 或默认安装位置）。
# 产物：src-tauri/gen/android/app/build/outputs/apk/universal/<debug|release>/EchoLoop_<版本>_<架构>-test.apk

set -euo pipefail

# ---------- 参数 ----------
TARGET="aarch64"
BUILD_TYPE="release"
SIGN="1"
INSTALL="0"

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      TARGET="${2:-}"
      [ -n "$TARGET" ] || { echo "--target 需要一个值（aarch64 / armv7 / i686 / x86_64 / all）"; exit 1; }
      shift 2
      ;;
    --debug)
      BUILD_TYPE="debug"
      shift
      ;;
    --release)
      BUILD_TYPE="release"
      shift
      ;;
    --unsigned)
      SIGN="0"
      shift
      ;;
    --install)
      INSTALL="1"
      shift
      ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数：$1（用 -h 看用法）"
      exit 1
      ;;
  esac
done

# ---------- 路径 ----------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT"

# Git Bash 下把路径转成两者都能认的形式（D:/a/b），交给 .exe / Java 更稳。
to_win() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

APK_ROOT="$ROOT/src-tauri/gen/android/app/build/outputs/apk/universal/$BUILD_TYPE"

# ---------- 环境检查 ----------
command -v pnpm >/dev/null 2>&1 || { echo "找不到 pnpm，请确认已安装并在 PATH 里"; exit 1; }

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK" ]; then
  for candidate in "$HOME/AppData/Local/Android/Sdk" "$LOCALAPPDATA/Android/Sdk" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if [ -d "$candidate" ]; then SDK="$candidate"; break; fi
  done
fi
[ -n "$SDK" ] && [ -d "$SDK" ] || { echo "找不到 Android SDK，请设置 ANDROID_HOME"; exit 1; }

BUILD_TOOLS="$(ls -1d "$SDK"/build-tools/*/ 2>/dev/null | sed 's:/$::' | sort -V | tail -n 1 || true)"
[ -n "$BUILD_TOOLS" ] || { echo "Android SDK 里没有 build-tools，请先在 SDK Manager 安装"; exit 1; }

ZIPALIGN="$BUILD_TOOLS/zipalign.exe"
[ -x "$ZIPALIGN" ] || ZIPALIGN="$BUILD_TOOLS/zipalign"
APKSIGNER="$BUILD_TOOLS/apksigner.bat"
[ -f "$APKSIGNER" ] || APKSIGNER="$BUILD_TOOLS/apksigner"
[ -x "$ZIPALIGN" ] || { echo "找不到 zipalign：$BUILD_TOOLS"; exit 1; }

# ---------- 版本号 ----------
PROPS="$ROOT/src-tauri/gen/android/app/tauri.properties"
VERSION="$(grep -E '^tauri\.android\.versionName=' "$PROPS" 2>/dev/null | cut -d= -f2 | tr -d '[:space:]')"
[ -n "$VERSION" ] || VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/src-tauri/tauri.conf.json" | head -n 1)"
VERSION_CODE="$(grep -E '^tauri\.android\.versionCode=' "$PROPS" 2>/dev/null | cut -d= -f2 | tr -d '[:space:]')"

case "$TARGET" in
  aarch64) TAG="arm64" ;;
  armv7)   TAG="arm" ;;
  i686)    TAG="x86" ;;
  x86_64)  TAG="x64" ;;
  all)     TAG="universal" ;;
  *)       TAG="$TARGET" ;;
esac

echo "== EchoLoop Android 构建 =="
echo "项目    : $ROOT"
echo "版本    : $VERSION (versionCode ${VERSION_CODE:-未读取})"
echo "类型    : $BUILD_TYPE"
echo "架构    : $TARGET"
echo "SDK     : $SDK"
echo "build-tools: $BUILD_TOOLS"
echo

# ---------- 构建 ----------
BUILD_ARGS=(tauri android build --apk)
[ "$BUILD_TYPE" = "debug" ] && BUILD_ARGS+=(--debug)
[ "$TARGET" = "all" ] || BUILD_ARGS+=(--target "$TARGET")

pnpm "${BUILD_ARGS[@]}"

UNSIGNED="$APK_ROOT/app-universal-$BUILD_TYPE-unsigned.apk"
[ -f "$UNSIGNED" ] || { echo "构建完没找到产物：$UNSIGNED"; exit 1; }

if [ "$SIGN" = "0" ]; then
  echo
  echo "未签名包：$(to_win "$UNSIGNED")"
  exit 0
fi

# ---------- 签名（调试证书，仅用于侧载测试） ----------
KS="$HOME/.android/debug.keystore"
if [ ! -f "$KS" ]; then
  echo "没有调试证书，生成一个：$KS"
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -v \
    -keystore "$(to_win "$KS")" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null
fi

OUT="$APK_ROOT/EchoLoop_${VERSION}_${TAG}-test.apk"
ALIGNED="$APK_ROOT/aligned-$TAG.apk"

echo
echo "对齐中…"
"$ZIPALIGN" -p -f 4 "$(to_win "$UNSIGNED")" "$(to_win "$ALIGNED")"

echo "签名中…"
"$APKSIGNER" sign \
  --ks "$(to_win "$KS")" \
  --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey \
  --out "$(to_win "$OUT")" "$(to_win "$ALIGNED")"
rm -f "$ALIGNED"

SIZE="$(du -h "$OUT" | cut -f1)"
echo
echo "完成：$(to_win "$OUT")（$SIZE）"

# ---------- 可选安装 ----------
if [ "$INSTALL" = "1" ]; then
  command -v adb >/dev/null 2>&1 || { echo "--install 需要 adb 在 PATH 里"; exit 1; }
  echo
  echo "安装到已连接设备…"
  adb install -r "$(to_win "$OUT")"
fi