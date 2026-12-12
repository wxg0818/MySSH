cask "myssh" do
  arch arm: "aarch64", intel: "x86_64"

  # The optional second component identifies a rebuild of the same app version.
  version "0.7.0"
  sha256 arm:   "4b696f9068e1154a8d47974d4371c757367f60e40ccf9b80b785e08bcd721e69",
         intel: "9d23b6b3c8a741f06ae9b522330079ed8ee7d1f0fad93d2f0a4c559d7ee41ab5"

  # Include the rebuild in the cache key so Homebrew fetches the updated DMG.
  revision_query = version.csv.second ? "?revision=#{version.csv.second}" : ""
  url "https://github.com/wxg0818/MySSH/releases/download/v#{version.csv.first}/MySSH-#{arch}-apple-darwin.dmg#{revision_query}"
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
