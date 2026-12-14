#!/bin/bash
# Fetches ONNX Runtime for iOS into ios/Vendor/onnxruntime.xcframework: the official NuGet
# package Microsoft.ML.OnnxRuntime (its CocoaPods download host serves a mismatched TLS
# certificate), pinned by version and SHA-256, the package and the xcframework inside it alike.
# Set WALLABY_ORT_PACKAGE to a downloaded .nupkg to skip the download.
set -euo pipefail

VERSION=1.32.0
PACKAGE_SHA=a9150bc2992cbbb6722070da9910e1ffa989a8bfc67bdd5bb8e745ca755641db
FRAMEWORK_SHA=339162cb352a4220321548b8387bc753e1b845633106c8c9cb9791ef2668b65e
URL="https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/$VERSION/microsoft.ml.onnxruntime.$VERSION.nupkg"

here="$(cd "$(dirname "$0")/.." && pwd)"
vendor="$here/Vendor"
stamp="$vendor/onnxruntime.xcframework/.wallaby-sha256"
if [[ -f "$stamp" && "$(cat "$stamp")" == "$FRAMEWORK_SHA" ]]; then
  exit 0
fi

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
package="${WALLABY_ORT_PACKAGE:-}"
if [[ -z "$package" ]]; then
  echo "Downloading ONNX Runtime $VERSION for iOS…"
  package="$work/onnxruntime.nupkg"
  curl --fail --location --silent --show-error --retry 3 --output "$package" "$URL"
fi
actual="$(sha256 "$package")"
[[ "$actual" == "$PACKAGE_SHA" ]] || { echo "ONNX Runtime package has SHA-256 $actual, expected $PACKAGE_SHA" >&2; exit 1; }

unzip -q -p "$package" runtimes/ios/native/onnxruntime.xcframework.zip > "$work/framework.zip"
actual="$(sha256 "$work/framework.zip")"
[[ "$actual" == "$FRAMEWORK_SHA" ]] || { echo "onnxruntime.xcframework.zip has SHA-256 $actual, expected $FRAMEWORK_SHA" >&2; exit 1; }

mkdir -p "$work/out"
unzip -q "$work/framework.zip" -d "$work/out"
[[ -d "$work/out/onnxruntime.xcframework" ]] || { echo "The package has no onnxruntime.xcframework" >&2; exit 1; }
mkdir -p "$vendor"
find "$vendor" -mindepth 1 -maxdepth 1 -name onnxruntime.xcframework -exec rm -rf {} +
mv "$work/out/onnxruntime.xcframework" "$vendor/"
echo "$FRAMEWORK_SHA" > "$stamp"
echo "ONNX Runtime $VERSION is in $vendor/onnxruntime.xcframework"
