require "yaml"
require "open3"

module ReleaseOrigin
  ORIGINS = %w[https://pwusage.fm.rodeo https://gridsquirrel.app].freeze

  def self.check(spec, archive = nil)
    origin = spec.dig("settings", "base", "PWUSAGE_RELEASE_API_ORIGIN")
    raise "Unexpected production origin" unless ORIGINS.include?(origin)

    %w[PWUsage PWUsageWidgets].each do |name|
      target = spec.fetch("targets").fetch(name)
      release = target.dig("settings", "configs", "Release")
      unless release.fetch("PWUSAGE_API_ORIGIN") == "$(PWUSAGE_RELEASE_API_ORIGIN)" &&
             !release.key?("PWUSAGE_RELEASE_API_ORIGIN") &&
             !target.dig("settings", "base").key?("PWUSAGE_RELEASE_API_ORIGIN") &&
             target.dig("info", "properties", "PWUSAGE_API_ORIGIN") == "$(PWUSAGE_API_ORIGIN)"
        raise "#{name} must inherit the production origin"
      end
    end
    return unless archive

    app = File.join(archive, "Products/Applications/PWUsage.app")
    [app, File.join(app, "PlugIns/PWUsageWidgets.appex")].each do |bundle|
      value, status = Open3.capture2("/usr/bin/plutil", "-extract", "PWUSAGE_API_ORIGIN", "raw",
                                    File.join(bundle, "Info.plist"))
      raise "Archived origin does not match release configuration" unless status.success? && value.chomp == origin
    end
  end
end

if $PROGRAM_NAME == __FILE__
  ReleaseOrigin.check(YAML.safe_load(File.read(File.join(__dir__, "project.yml"))), ARGV[0])
end
