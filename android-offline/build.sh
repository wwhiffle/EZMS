#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd "$(dirname "$0")" && pwd)
repo_dir=$(cd "$source_dir/.." && pwd)
output=${1:-"$repo_dir/build/ezms-offline.apk"}

find_sdk() {
  for candidate in \
    "${ANDROID_SDK_ROOT:-}" \
    "${ANDROID_HOME:-}" \
    "/usr/local/lib/android/sdk" \
    "$HOME/Android/Sdk" \
    "$HOME/Library/Android/sdk"; do
    if [[ -n $candidate && -d $candidate/build-tools && -d $candidate/platforms ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

sdk=$(find_sdk || true)
if [[ -z $sdk ]]; then
  echo '未找到 Android SDK。请设置 ANDROID_HOME 或直接通过 GitHub Actions 一键构建。' >&2
  exit 1
fi

if [[ -x "$sdk/build-tools/35.0.0/apksigner" ]]; then
  tools="$sdk/build-tools/35.0.0"
else
  latest_tools=$(find "$sdk/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)
  tools="$latest_tools"
fi

if [[ -f "$sdk/platforms/android-35/android.jar" ]]; then
  platform="$sdk/platforms/android-35/android.jar"
else
  latest_platform=$(find "$sdk/platforms" -mindepth 2 -maxdepth 2 -name android.jar | sort -V | tail -n 1)
  platform="$latest_platform"
fi

if [[ -z ${JAVA_HOME:-} && -x '/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/java' ]]; then
  export JAVA_HOME='/Applications/Android Studio.app/Contents/jbr/Contents/Home'
fi
javac=${JAVA_HOME:+"$JAVA_HOME/bin/"}javac
keytool=${JAVA_HOME:+"$JAVA_HOME/bin/"}keytool

for cmd in "$tools/aapt2" "$tools/d8" "$tools/zipalign" "$tools/apksigner" "$javac" "$keytool" zip; do
  if ! command -v "$cmd" >/dev/null 2>&1 && [[ ! -x $cmd ]]; then
    echo "缺少构建工具：$cmd" >&2
    exit 1
  fi
done

if [[ ! -f $platform ]]; then
  echo '未找到 Android Platform (android.jar)。' >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/assets" "$work/classes" "$work/dex"

# 复制全部离线运行所需的网页资源
for file in index.html guide.html app.js favicon.svg LICENSE; do
  cp "$repo_dir/$file" "$work/assets/$file"
done
for dir in board engine features guide-media shell styles worker; do
  cp -R "$repo_dir/$dir" "$work/assets/$dir"
done

# 生成临时清单（支持自定义应用名称）
manifest="$work/AndroidManifest.xml"
cp "$source_dir/AndroidManifest.xml" "$manifest"
if [[ -n ${EZMS_APP_NAME:-} ]]; then
  python3 - "$manifest" "$EZMS_APP_NAME" <<'PY'
import sys, xml.etree.ElementTree as ET
path, label = sys.argv[1], sys.argv[2]
ns = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ns)
tree = ET.parse(path)
app = tree.getroot().find("application")
app.set(f"{{{ns}}}label", label)
tree.write(path, encoding="utf-8", xml_declaration=True)
PY
fi

# 自动准备签名（若未提供自定义密钥库，则自动生成临时签名证书）
keystore=${EZMS_KEYSTORE:-}
key_alias=${EZMS_KEY_ALIAS:-ezms-offline}
key_pass=${EZMS_KEY_PASS:-ezms-offline-key}
if [[ -z $keystore ]]; then
  keystore="$work/ezms-offline.p12"
  "$keytool" -genkeypair \
    -keystore "$keystore" \
    -storetype PKCS12 \
    -storepass "$key_pass" \
    -keypass "$key_pass" \
    -alias "$key_alias" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=EZMS Offline, O=Local Build, C=CN" >/dev/null 2>&1
fi

"$tools/aapt2" compile --dir "$repo_dir/android/res" -o "$work/res.zip"
version_args=(--replace-version --version-code "${EZMS_VERSION_CODE:-1}")
if [[ -n ${EZMS_VERSION_NAME:-} ]]; then
  version_args+=(--version-name "$EZMS_VERSION_NAME")
fi

"$tools/aapt2" link \
  -I "$platform" \
  --manifest "$manifest" \
  -A "$work/assets" \
  -0 gif -0 png -0 jpg -0 webp \
  "${version_args[@]}" \
  -o "$work/unsigned.apk" \
  "$work/res.zip"

"$javac" --release 8 -Xlint:-options -classpath "$platform" -d "$work/classes" \
  "$source_dir"/{MainActivity,SystemBars}.java
"$tools/d8" --min-api 26 --lib "$platform" --output "$work/dex" \
  "$work"/classes/site/keye3tuido/ezms/offline/*.class
zip -q -j "$work/unsigned.apk" "$work/dex/classes.dex"
"$tools/zipalign" -f 4 "$work/unsigned.apk" "$work/aligned.apk"

"$tools/apksigner" sign \
  --ks "$keystore" \
  --ks-key-alias "$key_alias" \
  --ks-pass "pass:$key_pass" \
  --key-pass "pass:$key_pass" \
  --v4-signing-enabled false \
  --out "$work/signed.apk" \
  "$work/aligned.apk"
"$tools/apksigner" verify "$work/signed.apk"

mkdir -p "$(dirname "$output")"
install -m 644 "$work/signed.apk" "$output"
printf '离线 APK 已生成：%s\n' "$output"
