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
  version "0.4.0"
  sha256 arm:   "95b806b5b7b82d14f42a5ef6f577eef05f66b6b72cd3be2ba20959acf7bde631",
         intel: "1ea3d5c85b771c094af2e856f8549c9ef6d8977aaa34d943516d168a80a4a39c"

  url "https://github.com/wxg0818/MySSH/releases/download/v#{version}/MySSH-#{arch}-apple-darwin.dmg",
      using: MySSHReleaseDownloadStrategy
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
