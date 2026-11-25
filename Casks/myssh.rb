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
  version "0.3.0"
  sha256 arm:   "556e6decdef6bf9cf2d8cc57ab4801f594af25a74801db3f14ff40fe91438977",
         intel: "8126e7cb2cfad0edd326565ef7d989c0677d6b0222fb0acecd29d6a899910396"

  url "https://github.com/wxg0818/MySSH/releases/download/v#{version}/MySSH-#{arch}-apple-darwin.dmg",
      using: MySSHReleaseDownloadStrategy
  name "MySSH"
  desc "SSH and SFTP desktop client"
  homepage "https://github.com/wxg0818/MySSH"

  app "MySSH.app"
end
