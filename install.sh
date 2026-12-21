#!/bin/sh
# MySSH installation script
# Run from a MySSH checkout. Private release downloads require GitHub CLI access.

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# GitHub repository
REPO="wxg0818/MySSH"
BINARY_NAME="myssh-tui"
LEGACY_BINARY_NAME="omny"
APPIMAGE_NAME="myssh"

# Print colored messages
print_info() {
    printf "${BLUE}[INFO]${NC} %s\n" "$1"
}

print_success() {
    printf "${GREEN}[SUCCESS]${NC} %s\n" "$1"
}

print_error() {
    printf "${RED}[ERROR]${NC} %s\n" "$1"
}

print_warning() {
    printf "${YELLOW}[WARNING]${NC} %s\n" "$1"
}

# Detect OS and architecture
detect_platform() {
    OS="$(uname -s)"
    ARCH="$(uname -m)"
    IS_TERMUX=0
    EXT=""

    # Termux reports OS=Linux from uname but uses Bionic libc and a
    # non-standard prefix. Detect it first so we pick a static musl build
    # and install into $PREFIX/bin instead of /usr/local/bin.
    if [ -n "${TERMUX_VERSION:-}" ] || \
       { [ -n "${PREFIX:-}" ] && [ -d "${PREFIX}/bin" ] && \
         [ "${PREFIX#*/com.termux/}" != "${PREFIX}" ]; }; then
        IS_TERMUX=1
        PLATFORM="unknown-linux-musl"
        INSTALL_DIR="$PREFIX/bin"
        print_info "Termux detected"
    else
        case "$OS" in
            Linux*)
                PLATFORM="unknown-linux-gnu"
                INSTALL_DIR="/usr/local/bin"
                ;;
            Darwin*)
                PLATFORM="apple-darwin"
                INSTALL_DIR="/usr/local/bin"
                ;;
            MINGW*|MSYS*|CYGWIN*)
                PLATFORM="pc-windows-msvc"
                INSTALL_DIR="$HOME/bin"
                EXT=".exe"
                print_warning "Windows detected. Manual PATH configuration may be required."
                ;;
            *)
                print_error "Unsupported OS: $OS"
                exit 1
                ;;
        esac
    fi

    case "$ARCH" in
        x86_64|amd64)
            ARCH="x86_64"
            ;;
        aarch64|arm64)
            ARCH="aarch64"
            ;;
        *)
            print_error "Unsupported architecture: $ARCH"
            exit 1
            ;;
    esac

    # aarch64 Linux ships only as a static musl build — one binary that runs on
    # every ARM64 Linux distro (glibc or not). No gnu archive is released.
    if [ "$PLATFORM" = "unknown-linux-gnu" ] && [ "$ARCH" = "aarch64" ]; then
        PLATFORM="unknown-linux-musl"
    fi

    TARGET="${ARCH}-${PLATFORM}"
    print_info "Detected platform: $TARGET"
}

# Get latest release version
get_latest_release() {
    print_info "Fetching latest release version..."

    _api_url="https://api.github.com/repos/$REPO/releases/latest"
    USE_GH=0
    if command -v gh >/dev/null 2>&1 && \
       RELEASE_JSON=$(GH_PROMPT_DISABLED=1 gh api "repos/$REPO/releases/latest" 2>/dev/null); then
        USE_GH=1
    elif command -v curl >/dev/null 2>&1; then
        RELEASE_JSON=$(curl -fsSL "$_api_url") || RELEASE_JSON=""
    elif command -v wget >/dev/null 2>&1; then
        RELEASE_JSON=$(wget -qO- "$_api_url") || RELEASE_JSON=""
    else
        print_error "Neither curl nor wget found. Please install one of them."
        exit 1
    fi

    # Match the field value in both pretty-printed and compact responses.
    VERSION=$(printf '%s\n' "$RELEASE_JSON" | tr ',' '\n' | \
              sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p')
    if [ -z "$VERSION" ]; then
        print_error "Failed to fetch latest release version"
        print_info "For a private release, run 'gh auth login' with a GitHub account that has repository access."
        exit 1
    fi

    print_info "Latest version: $VERSION"
}

# Download and extract binary
download_and_install() {
    if [ "$PLATFORM" = "pc-windows-msvc" ]; then
        ARCHIVE_EXT="zip"
    else
        ARCHIVE_EXT="tar.gz"
    fi

    ARCHIVE_NAME=""
    # v0.2.0 used My-* for archives containing the original omny binary.
    for _prefix in "$BINARY_NAME" My "$LEGACY_BINARY_NAME"; do
        _candidate="${_prefix}-${TARGET}.${ARCHIVE_EXT}"
        if [ -n "$(release_asset_digest "$_candidate")" ]; then
            ARCHIVE_NAME="$_candidate"
            break
        fi
    done
    if [ -z "$ARCHIVE_NAME" ]; then
        print_error "This release does not include a MySSH terminal build for $TARGET."
        print_info "See the README for MySSH terminal builds with Cargo or Nix."
        exit 1
    fi
    download_release_asset "$ARCHIVE_NAME" || exit 1
    ARCHIVE_FILE="$ASSET_PATH"

    print_info "Extracting archive..."

    # Extract based on archive type
    if [ "$ARCHIVE_EXT" = "zip" ]; then
        unzip -q "$ARCHIVE_FILE" -d "$TMP_DIR"
    else
        tar -xzf "$ARCHIVE_FILE" -C "$TMP_DIR"
    fi

    # Find the binary
    BINARY_PATH="$(find "$TMP_DIR" -name "${BINARY_NAME}${EXT}" -type f | head -n 1)"
    if [ -z "$BINARY_PATH" ]; then
        BINARY_PATH="$(find "$TMP_DIR" -name "${LEGACY_BINARY_NAME}${EXT}" -type f | head -n 1)"
    fi

    if [ ! -f "$BINARY_PATH" ]; then
        print_error "Binary not found in archive"
        exit 1
    fi

    # Create install directory if it doesn't exist
    if [ ! -d "$INSTALL_DIR" ]; then
        print_info "Creating install directory: $INSTALL_DIR"
        mkdir -p "$INSTALL_DIR"
    fi

    # Install the binary
    print_info "Installing to $INSTALL_DIR..."

    if [ -w "$INSTALL_DIR" ]; then
        install_tui_binaries
    elif [ "$IS_TERMUX" = "1" ]; then
        # Termux has no sudo; $PREFIX/bin should already be writable.
        print_error "Install directory $INSTALL_DIR is not writable"
        exit 1
    else
        # Need sudo for system directories
        print_warning "Installing to system directory requires sudo privileges"
        install_tui_binaries sudo
    fi

    print_success "Binary installed to: $INSTALL_DIR/$BINARY_NAME${EXT}"
}

# An optional sudo prefix gives both commands the same installation owner.
install_tui_binaries() {
    "$@" install -m 755 "$BINARY_PATH" "$INSTALL_DIR/$BINARY_NAME${EXT}"
    if [ "$PLATFORM" = "pc-windows-msvc" ]; then
        "$@" install -m 755 "$BINARY_PATH" "$INSTALL_DIR/$LEGACY_BINARY_NAME${EXT}"
    else
        "$@" ln -sfn "$BINARY_NAME" "$INSTALL_DIR/$LEGACY_BINARY_NAME"
    fi
}

# Check if installation was successful
verify_installation() {
    print_info "Verifying installation..."

    # Check if binary is in PATH
    if command -v "$BINARY_NAME" >/dev/null 2>&1; then
        INSTALLED_VERSION=$($BINARY_NAME --version | head -n 1)
        print_success "Installation successful! $INSTALLED_VERSION"
        print_info "Run '$BINARY_NAME' to get started"
    else
        print_warning "$BINARY_NAME installed but not found in PATH"
        print_info "Add $INSTALL_DIR to your PATH or run: $INSTALL_DIR/$BINARY_NAME"

        # Suggest PATH configuration
        SHELL_NAME="$(basename "$SHELL")"
        case "$SHELL_NAME" in
            bash)
                CONFIG_FILE="$HOME/.bashrc"
                ;;
            zsh)
                CONFIG_FILE="$HOME/.zshrc"
                ;;
            fish)
                CONFIG_FILE="$HOME/.config/fish/config.fish"
                ;;
            *)
                CONFIG_FILE="$HOME/.profile"
                ;;
        esac

        print_info "To add to PATH, run:"
        print_info "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> $CONFIG_FILE"
        print_info "  source $CONFIG_FILE"
    fi
}

# Install man page
install_man_page() {
    # Skip man page installation on Windows
    if [ "$PLATFORM" = "pc-windows-msvc" ]; then
        return
    fi

    print_info "Installing man page..."

    if [ "$IS_TERMUX" = "1" ]; then
        MAN_DIR="$PREFIX/share/man/man1"
    else
        MAN_DIR="/usr/local/share/man/man1"
    fi

    # Download to a temp file first — needs no privileges. Placing it into a
    # system man directory may require sudo, mirroring the binary install above.
    MAN_TMP="$TMP_DIR/$BINARY_NAME.1"
    if ! download_repository_file "doc/$BINARY_NAME.1" "$MAN_TMP" &&
       ! download_repository_file "doc/$LEGACY_BINARY_NAME.1" "$MAN_TMP"; then
        print_info "Man page installation skipped (download failed)"
        return
    fi

    if install_tui_man_pages 2>/dev/null ||
       { [ "$IS_TERMUX" != "1" ] && install_tui_man_pages sudo 2>/dev/null; }; then
        print_success "Man page installed. Run 'man $BINARY_NAME' for documentation"
    else
        print_info "Man page installation skipped (optional)"
    fi
}

install_tui_man_pages() {
    "$@" mkdir -p "$MAN_DIR" &&
        "$@" install -m 644 "$MAN_TMP" "$MAN_DIR/$BINARY_NAME.1" &&
        "$@" ln -sfn "$BINARY_NAME.1" "$MAN_DIR/$LEGACY_BINARY_NAME.1"
}

# Read the named asset's digest from GitHub's release response. An empty result
# means the asset is absent. Older assets without a digest return "missing".
release_asset_digest() {
    printf '%s\n' "$RELEASE_JSON" | LC_ALL=C awk -v wanted="$1" '
        {
            rest = $0
            # Consume quoted strings intact, including escapes in the release notes.
            while (match(rest, /"([^"\\]|\\.)*"|[][{}:,]/)) {
                token = substr(rest, RSTART, RLENGTH)
                rest = substr(rest, RSTART + RLENGTH)
                if (token == "{") {
                    depth++
                } else if (token == "}") {
                    if (in_assets && depth == 2) {
                        if (name == wanted) {
                            print (digest == "" ? "missing" : digest)
                            exit
                        }
                        name = digest = ""
                    }
                    depth--
                } else if (depth == 1 && token == "[" && field == "\"assets\"" && previous == ":") {
                    in_assets = 1
                } else if (depth == 1 && token == "]") {
                    in_assets = 0
                } else if (in_assets && depth == 2 && previous == ":" && token ~ /^"/) {
                    if (field == "\"name\"") name = substr(token, 2, length(token) - 2)
                    if (field == "\"digest\"") digest = substr(token, 2, length(token) - 2)
                }
                if (token == ":") field = previous
                previous = token
            }
        }'
}

download_file() {
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$1" -o "$2"
    else
        wget -qO "$2" "$1"
    fi
}

download_release_file() {
    if [ "$USE_GH" = "1" ]; then
        GH_PROMPT_DISABLED=1 gh release download "$VERSION" --repo "$REPO" \
            --pattern "$1" --output "$2" --clobber 2>/dev/null
    else
        download_file "https://github.com/$REPO/releases/download/$VERSION/$1" "$2"
    fi
}

download_repository_file() {
    if [ "$USE_GH" = "1" ]; then
        _content=$(GH_PROMPT_DISABLED=1 gh api "repos/$REPO/contents/$1?ref=$VERSION" \
            --jq '.content' 2>/dev/null) || return 1
        [ -n "$_content" ] && printf '%s' "$_content" | base64 -d > "$2"
    else
        download_file "https://raw.githubusercontent.com/$REPO/$VERSION/$1" "$2" 2>/dev/null
    fi
}

# Verify the GitHub asset digest before installing. Older releases may provide
# the checksum in a SHA256SUMS asset instead.
# Args: <asset-name>. On success sets $ASSET_PATH to the file; returns 1 on failure.
download_release_asset() {
    _name="$1"
    _digest=$(release_asset_digest "$_name")
    if [ -z "$_digest" ]; then
        print_error "This release does not include $_name."
        return 1
    fi

    ASSET_PATH="$TMP_DIR/$_name"
    print_info "Downloading $_name..."
    download_release_file "$_name" "$ASSET_PATH" || { print_error "Download failed: $_name"; return 1; }

    if command -v sha256sum >/dev/null 2>&1; then
        _sha_check="sha256sum -c -"
    elif command -v shasum >/dev/null 2>&1; then
        _sha_check="shasum -a 256 -c -"
    else
        print_warning "no sha256 tool found — skipping verification"
        return 0
    fi

    case "$_digest" in
        sha256:*)
            _checksum="${_digest#sha256:}  $_name"
            ;;
        missing)
            if ! download_release_file "SHA256SUMS" "$TMP_DIR/SHA256SUMS"; then
                print_error "No checksum available for $_name."
                return 1
            fi
            _checksum=$(awk -v name="$_name" '$2 == name' "$TMP_DIR/SHA256SUMS")
            if [ -z "$_checksum" ] && [ "${_name#My-}" != "$_name" ]; then
                _checksum=$(awk -v old="omny-${_name#My-}" -v new="$_name" \
                    '$2 == old {print $1 "  " new; exit}' "$TMP_DIR/SHA256SUMS")
            fi
            ;;
        *)
            print_error "Unsupported checksum for $_name."
            return 1
            ;;
    esac

    if ! (cd "$TMP_DIR" && printf '%s\n' "$_checksum" | $_sha_check); then
        print_error "Checksum verification failed for $_name."
        return 1
    fi
    print_success "Checksum verified"
}

# Install the GUI desktop app. Returns non-zero when unavailable for the platform.
install_gui() {
    # Set when no desktop build exists for this platform at all, as opposed to one
    # that exists and failed to install. The caller falls back to the TUI on the
    # first and reports failure on the second.
    GUI_UNAVAILABLE=0

    # Public GUI asset names (v1.0.0+ append `-${VERSION}`, with fallback to
    # unversioned names for older releases).
    case "$PLATFORM" in
        apple-darwin)
            GUI_ASSET="MySSH-${TARGET}-${VERSION}.dmg"
            GUI_ASSET_LEGACY="MySSH-${TARGET}.dmg"
            ;;
        unknown-linux-gnu)
            GUI_ASSET="MySSH-${ARCH}-${VERSION}.AppImage"
            GUI_ASSET_LEGACY="MySSH-${ARCH}.AppImage"
            ;;
        pc-windows-msvc)
            GUI_ASSET="MySSH-${ARCH}-setup-${VERSION}.exe"
            GUI_ASSET_LEGACY="MySSH-${ARCH}-setup.exe"
            ;;
        *)
            GUI_UNAVAILABLE=1
            print_warning "The desktop GUI is not available for $TARGET."
            return 1
            ;;
    esac

    if [ -z "$(release_asset_digest "$GUI_ASSET")" ] && [ -n "$(release_asset_digest "$GUI_ASSET_LEGACY")" ]; then
        GUI_ASSET="$GUI_ASSET_LEGACY"
    fi

    case "$PLATFORM" in
        apple-darwin)      install_gui_macos ;;
        unknown-linux-gnu) install_gui_linux ;;
        pc-windows-msvc)   install_gui_windows ;;
    esac
}

install_gui_macos() {
    download_release_asset "$GUI_ASSET" || return 1
    DMG="$ASSET_PATH"
    print_info "Mounting disk image..."
    # hdiutil prints tab-separated fields, and a volume name already taken is mounted
    # as "MySSH 1" — so anything that stops at the first space picks up whatever the
    # user left mounted and installs that instead. Take the last field of the last row.
    _attach=$(hdiutil attach -nobrowse -readonly "$DMG" 2>/dev/null || true)
    MOUNT=$(printf '%s\n' "$_attach" \
            | awk -F'\t' '$NF ~ /^\/Volumes\//{m=$NF} END{print m}')
    if [ -z "$MOUNT" ]; then
        # The image may be attached even when its mount point cannot be read, and an
        # orphan left in /Volumes is what makes the next run pick the wrong volume.
        _dev=$(printf '%s\n' "$_attach" | awk '/^\/dev\//{d=$1} END{print d}')
        [ -z "$_dev" ] || hdiutil detach "$_dev" >/dev/null 2>&1 || true
        print_error "Failed to mount $GUI_ASSET"
        return 1
    fi
    APP=$(find "$MOUNT" -maxdepth 1 -name '*.app' | head -n 1 || true)
    if [ -z "$APP" ]; then
        print_error "No .app found in $GUI_ASSET"
        hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
        return 1
    fi
    APP_NAME=$(basename "$APP")
    print_info "Installing $APP_NAME to /Applications..."
    # Guard the copy explicitly: in `--both` mode set -e is suppressed (the call
    # is left of `||`), so an unguarded failure would fall through to a false
    # "installed" message. Always detach the image on the way out.
    _copy_failed=0
    if [ -w /Applications ]; then
        rm -rf "/Applications/$APP_NAME"
        cp -R "$APP" /Applications/ || _copy_failed=1
    else
        print_warning "Installing into /Applications requires sudo privileges"
        sudo rm -rf "/Applications/$APP_NAME"
        sudo cp -R "$APP" /Applications/ || _copy_failed=1
    fi
    hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
    if [ "$_copy_failed" = "1" ]; then
        print_error "Failed to copy $APP_NAME to /Applications"
        return 1
    fi
    # The app is unsigned; clearing quarantine lets it open without a Gatekeeper
    # prompt (a curl download carries none, so this is just belt-and-suspenders).
    xattr -dr com.apple.quarantine "/Applications/$APP_NAME" 2>/dev/null || true
    print_success "$APP_NAME installed. Launch it from Applications or Launchpad."
}

# Only retire an AppImage installed by MySSH. The legacy name is also used by
# the upstream project, which may be installed separately.
drop_appimage_install() {
    _launcher="$APPS_DIR/$1.desktop"
    if [ -f "$_launcher" ] &&
       grep -Fxq 'Name=MySSH' "$_launcher" &&
       grep -Fxq "Exec=$INSTALL_DIR/$1" "$_launcher"; then
        if rm -f "$INSTALL_DIR/$1" 2>/dev/null || sudo rm -f "$INSTALL_DIR/$1" 2>/dev/null; then
            rm -f "$_launcher" "$ICON_DIR/$1.png" 2>/dev/null || true
        fi
    fi
}

install_gui_linux() {
    APPS_DIR="$HOME/.local/share/applications"
    ICON_DIR="$HOME/.local/share/icons"

    # Prefer a native package where one exists — it integrates into the app menu,
    # needs no FUSE, and links the distro's own WebKit instead of the runtime the
    # AppImage ships (which black-screens on some Wayland setups). Fall back to
    # the portable AppImage everywhere else.
    _rpm_host=0
    if command -v rpm >/dev/null 2>&1 && command -v dnf >/dev/null 2>&1; then
        _rpm_host=1
        _rpm_asset="MySSH-${ARCH}-${VERSION}.rpm"
        if [ -z "$(release_asset_digest "$_rpm_asset")" ]; then
            _rpm_asset="MySSH-${ARCH}.rpm"
        fi
        if download_release_asset "$_rpm_asset"; then
            print_info "Installing the .rpm package..."
            if sudo dnf install -y "$ASSET_PATH"; then
                drop_appimage_install "$APPIMAGE_NAME"
                drop_appimage_install omnyssh
                print_success "MySSH installed. Launch it from your application menu."
                return 0
            fi
        fi
        # A release that predates the .rpm, or a dnf host that has no WebKitGTK 4.1 to
        # satisfy it (RHEL 9 and its rebuilds), must not end the install here. The
        # AppImage is portable, but it needs FUSE and a new enough glibc — hence the
        # hedge rather than a promise.
        print_warning "The .rpm could not be installed — trying the AppImage instead"
    fi

    # Never on an RPM host, even one that happens to have dpkg: unpacking a .deb onto
    # an RPM-managed filesystem is worse than the portable AppImage.
    if [ "$_rpm_host" = 0 ] && command -v dpkg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
        _deb_asset="MySSH-${ARCH}-${VERSION}.deb"
        if [ -z "$(release_asset_digest "$_deb_asset")" ]; then
            _deb_asset="MySSH-${ARCH}.deb"
        fi
        if download_release_asset "$_deb_asset"; then
            print_info "Installing the .deb package..."
            sudo dpkg -i "$ASSET_PATH" || sudo apt-get install -f -y || true
            # `apt-get install -f` resolves an unsatisfiable dependency by removing the
            # package dpkg just unpacked, and exits 0 having done it — so the exit status
            # is no answer. Neither is `dpkg -s`, which succeeds for a package left
            # half-configured, removed-but-not-purged, or still at its previous version.
            # Ask the file what it is, then ask dpkg whether exactly that is installed.
            _pkg=$(dpkg-deb -f "$ASSET_PATH" Package 2>/dev/null || true)
            _pkg_version=$(dpkg-deb -f "$ASSET_PATH" Version 2>/dev/null || true)
            _installed=$(dpkg-query -W -f='${db:Status-Status} ${Version}' \
                         "$_pkg" 2>/dev/null || true)
            if [ -n "$_pkg" ] && [ "$_installed" = "installed $_pkg_version" ]; then
                drop_appimage_install "$APPIMAGE_NAME"
                drop_appimage_install omnyssh
                print_success "MySSH installed. Launch it from your application menu."
                return 0
            fi
        fi
        # Same hedge as the rpm branch above: a host too old for the package still
        # gets a shot at the portable AppImage rather than a failed install.
        print_warning "The .deb could not be installed — trying the AppImage instead"
    fi

    download_release_asset "$GUI_ASSET" || return 1
    APPIMAGE="$ASSET_PATH"
    TARGET_BIN="$INSTALL_DIR/$APPIMAGE_NAME"
    print_info "Installing the AppImage to $TARGET_BIN..."
    # Guarded rather than left to `set -e`: the caller runs this inside an `if`, which
    # suspends errexit, and an AppImage that is not executable installs to silence.
    chmod +x "$APPIMAGE" || { print_error "Failed to make the AppImage executable"; return 1; }
    if [ -w "$INSTALL_DIR" ]; then
        mv "$APPIMAGE" "$TARGET_BIN" || { print_error "Failed to install AppImage to $TARGET_BIN"; return 1; }
    else
        sudo mv "$APPIMAGE" "$TARGET_BIN" || { print_error "Failed to install AppImage to $TARGET_BIN"; return 1; }
        sudo chmod +x "$TARGET_BIN"
    fi
    # Best-effort menu integration (no root needed).
    mkdir -p "$APPS_DIR" "$ICON_DIR" || return 1
    if download_repository_file "crates/myssh-gui/icons/128x128.png" "$TMP_DIR/AppImage-icon.png" ||
       download_repository_file "crates/omnyssh-gui/icons/128x128.png" "$TMP_DIR/AppImage-icon.png"; then
        cp "$TMP_DIR/AppImage-icon.png" "$ICON_DIR/$APPIMAGE_NAME.png"
    fi
    cat > "$APPS_DIR/$APPIMAGE_NAME.desktop" <<EOF || return 1
[Desktop Entry]
Name=MySSH
Comment=SSH dashboard, terminal, and SFTP file manager
Exec=$TARGET_BIN
Icon=$APPIMAGE_NAME
Type=Application
Categories=Utility;Network;
Terminal=false
EOF
    drop_appimage_install omnyssh
    print_success "MySSH installed to $TARGET_BIN and added to your app menu."
    print_info "AppImages need FUSE; if it won't start, install 'libfuse2' or run with --appimage-extract-and-run."
}

install_gui_windows() {
    download_release_asset "$GUI_ASSET" || return 1
    SETUP="$ASSET_PATH"
    print_info "Launching the installer..."
    if command -v cygpath >/dev/null 2>&1; then
        cmd //c start "" "$(cygpath -w "$SETUP")" || true
    else
        "$SETUP" || true
    fi
    print_info "Follow the installer prompts — MySSH will appear in the Start Menu."
}

usage() {
    cat <<EOF
MySSH installer

Usage: install.sh [--gui | --tui | --both]

  --gui    Install the desktop GUI app (default)
  --tui    Install '$BINARY_NAME' when the release includes a TUI archive
  --both   Install both when the release includes a TUI archive

Set MYSSH_INSTALL=gui|tui|both to choose a component.
Piped runs (curl | sh) default to --gui.
EOF
}

# Prefer a CLI flag, then the environment, then the interactive choice.
select_components() {
    COMPONENTS="${MYSSH_INSTALL:-${OMNYSSH_INSTALL:-}}"
    while [ $# -gt 0 ]; do
        case "$1" in
            --tui) COMPONENTS="tui" ;;
            --gui) COMPONENTS="gui" ;;
            --both|--all) COMPONENTS="both" ;;
            -h|--help) usage; exit 0 ;;
            *) print_warning "Ignoring unknown option: $1" ;;
        esac
        shift
    done

    if [ -z "$COMPONENTS" ]; then
        if [ -t 0 ]; then
            printf "Install which component? [1] GUI (desktop)  [2] TUI (%s)  [3] Both  (default 1): " "$BINARY_NAME"
            read -r _choice
            case "$_choice" in
                2) COMPONENTS="tui" ;;
                3) COMPONENTS="both" ;;
                *) COMPONENTS="gui" ;;
            esac
        else
            COMPONENTS="gui"
        fi
    fi
}

# Main installation flow
main() {
    select_components "$@"

    echo ""
    echo "╔═══════════════════════════════════════╗"
    echo "║                                       ║"
    echo "║   MySSH Installation Script         ║"
    echo "║   SSH Dashboard & Server Manager      ║"
    echo "║                                       ║"
    echo "╚═══════════════════════════════════════╝"
    echo ""

    detect_platform
    get_latest_release

    # One temp dir for every download; cleaned up on exit.
    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "$TMP_DIR"' EXIT

    case "$COMPONENTS" in
        gui)
            # Older releases may include a TUI build for platforms without a GUI.
            if ! install_gui; then
                [ "$GUI_UNAVAILABLE" = "1" ] || exit 1
                print_info "Checking for a terminal build for $TARGET..."
                COMPONENTS="tui"
                download_and_install
                install_man_page
                verify_installation
            fi
            ;;
        both)
            download_and_install
            install_man_page
            verify_installation
            install_gui || print_warning "GUI install skipped/failed; the TUI is installed."
            ;;
        *)
            download_and_install
            install_man_page
            verify_installation
            ;;
    esac

    echo ""
    print_success "Installation complete!"
    echo ""
    print_info "Next steps:"
    if [ "$COMPONENTS" != "gui" ]; then
        print_info "  1. Run '$BINARY_NAME' to start the terminal app"
        print_info "  2. See the README for config locations and 'man $BINARY_NAME' for CLI options."
    fi
    if [ "$COMPONENTS" = "gui" ] || [ "$COMPONENTS" = "both" ]; then
        print_info "  • Launch the MySSH desktop app from your applications menu"
    fi
    print_info "  • Visit https://github.com/$REPO for more info"
    echo ""
}

main "$@"
