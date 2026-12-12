cask "myssh" do
  arch arm: "aarch64", intel: "x86_64"

  # The optional second component identifies a rebuild of the same app version.
  version "0.6.0,1"
  sha256 arm:   "5566f95f11c5c7ac14a223a8505c2de6bd1431e5c1e475aa2e8aaba3ee49420d",
         intel: "808a171fc68f2576e665ab003b97b5bad5d219ed6ee964638790c340a9974589"

  # Include the rebuild in the cache key so Homebrew fetches the updated DMG.
  revision_query = version.csv.second ? "?revision=#{version.csv.second}" : ""
  url "https://github.com/wxg0818/MySSH/releases/download/v#{version.csv.first}/MySSH-#{arch}-apple-darwin.dmg#{revision_query}"
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
