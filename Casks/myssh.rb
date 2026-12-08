# The release lives in a private repository. Let gh use its existing session so
# a token is never embedded in the cask, URL, or command arguments.
class MySSHReleaseDownloadStrategy < AbstractFileDownloadStrategy
  def fetch(timeout: nil)
    destination = cached_location
    destination.dirname.mkpath
    lock = DownloadLock.new(temporary_path)
    lock.lock

    unless destination.file?
      gh = which("gh", ORIGINAL_PATHS)
      raise "GitHub CLI is required. Run `brew install gh` and `gh auth login` with an account that can read wxg0818/MySSH." unless gh

      tag, filename = URI(url).path.split("/").last(2)
      ok = system(
        { "GH_PROMPT_DISABLED" => "1" },
        gh.to_s,
        "release", "download", tag, "--repo", "wxg0818/MySSH",
        "--pattern", filename, "--output", temporary_path.to_s, "--clobber",
        out: File::NULL, err: File::NULL
      )
      unless ok && temporary_path.file?
        raise "Could not download #{filename} from wxg0818/MySSH. Check your connection and `gh auth status`."
      end
      temporary_path.rename(destination)
    end

    create_symlink_to_cached_download(destination)
  ensure
    lock&.unlock(unlink: true)
  end
end

cask "myssh" do
  arch arm: "aarch64", intel: "x86_64"

  # The optional second component identifies a rebuild of the same app version.
  version "0.6.0,1"
  sha256 arm:   "5566f95f11c5c7ac14a223a8505c2de6bd1431e5c1e475aa2e8aaba3ee49420d",
         intel: "808a171fc68f2576e665ab003b97b5bad5d219ed6ee964638790c340a9974589"

  # Include the rebuild in the cache key so Homebrew fetches the updated DMG.
  revision_query = version.csv.second ? "?revision=#{version.csv.second}" : ""
  url "https://github.com/wxg0818/MySSH/releases/download/v#{version.csv.first}/MySSH-#{arch}-apple-darwin.dmg#{revision_query}",
      using: MySSHReleaseDownloadStrategy
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
