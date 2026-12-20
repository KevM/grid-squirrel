require "tmpdir"
require_relative "release-origin"

def rejected
  yield
rescue RuntimeError
  return
else
  raise "Expected preflight rejection"
end

def spec
  YAML.safe_load(File.read(File.join(__dir__, "project.yml")))
end

ReleaseOrigin.check(spec)
ReleaseOrigin::ORIGINS.each do |origin|
  candidate = spec
  candidate["settings"]["base"]["PWUSAGE_RELEASE_API_ORIGIN"] = origin
  Dir.mktmpdir do |archive|
    app = File.join(archive, "Products/Applications/PWUsage.app")
    widget = File.join(app, "PlugIns/PWUsageWidgets.appex")
    FileUtils.mkdir_p(widget)
    write = lambda do |bundle, value|
      File.write(File.join(bundle, "Info.plist"), <<~XML)
        <plist version="1.0"><dict><key>PWUSAGE_API_ORIGIN</key><string>#{value}</string></dict></plist>
      XML
    end
    write.call(app, origin)
    write.call(widget, origin)
    ReleaseOrigin.check(candidate, archive)
    [app, widget].each do |bundle|
      write.call(bundle, "https://beta.gridsquirrel.app")
      rejected { ReleaseOrigin.check(candidate, archive) }
      write.call(bundle, origin)
    end
  end
end

%w[PWUsage PWUsageWidgets].each do |name|
  candidate = spec
  candidate["targets"][name]["settings"]["configs"]["Release"]["PWUSAGE_API_ORIGIN"] = "https://pwusage.fm.rodeo"
  rejected { ReleaseOrigin.check(candidate) }
end
candidate = spec
candidate["settings"]["base"]["PWUSAGE_RELEASE_API_ORIGIN"] = "https://beta.gridsquirrel.app"
rejected { ReleaseOrigin.check(candidate) }
puts "Release origin checks passed"
