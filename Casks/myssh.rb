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

  # Bump the version and both DMG checksums together for each release.
  version "0.6.0"
  sha256 arm:   "0b54c2613dfb0cd721832473b97cd55edc3f0272ff8f275d4cab964db9576438",
         intel: "aebc4f8fbc4f7e3fec0d2eec977f12b7d5386b48af35946d68816a5d004217cf"

  url "https://github.com/wxg0818/MySSH/releases/download/v#{version}/MySSH-#{arch}-apple-darwin.dmg",
      using: MySSHReleaseDownloadStrategy
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
