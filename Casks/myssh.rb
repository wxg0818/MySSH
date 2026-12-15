cask "myssh" do
  arch arm: "aarch64", intel: "x86_64"

  # The optional second component identifies a rebuild of the same app version.
  version "0.8.0"
  sha256 arm:   "2d5a2a0f3154e3130244d3e637e48492fefa11937957b2593fce33831bd72fa0",
         intel: "9794dbea82928637c7ee02ba5aa1a10f4dd7d20db0878265a0631c67fc0db77c"

  # Include the rebuild in the cache key so Homebrew fetches the updated DMG.
  revision_query = version.csv.second ? "?revision=#{version.csv.second}" : ""
  url "https://github.com/wxg0818/MySSH/releases/download/v#{version.csv.first}/MySSH-#{arch}-apple-darwin.dmg#{revision_query}"
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
