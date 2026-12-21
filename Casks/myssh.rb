cask "myssh" do
  arch arm: "aarch64", intel: "x86_64"

  # The optional second component identifies a rebuild of the same app version.
  version "0.9.0"
  sha256 arm:   "74ae508dedaa1606085aa398ec4f27ff16c45c697de7a99ba2462eae8a782e28",
         intel: "c84da7d841f33d5deef0fb6d90eb62aed2979b84a6ca8b254c00f9fdc3dfc825"

  # Include the rebuild in the cache key so Homebrew fetches the updated DMG.
  # Releases from v1.0.0 onward include `-v<version>` in the DMG filename.
  revision_query = version.csv.second ? "?revision=#{version.csv.second}" : ""
  asset_suffix = version.csv.first == "0.9.0" ? "" : "-v#{version.csv.first}"
  url "https://github.com/wxg0818/MySSH/releases/download/v#{version.csv.first}/MySSH-#{arch}-apple-darwin#{asset_suffix}.dmg#{revision_query}"
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
