#!/usr/bin/env ruby
require "fileutils"
require "open3"
require "tmpdir"
require "yaml"

script = File.expand_path("check-macos-runners.rb", __dir__)
cases = [
  ["public", "macos-15", true],
  ["public", "macos-26", true],
  ["public", ["self-hosted", "macos"], false],
  ["public", ["Self-Hosted", "macos"], false],
  ["public", ["macos"], false],
  ["public", ["macos", "arm64"], false],
  ["public", ["MaCoS", "ArM64"], false],
  ["public", ["SeLf-HoStEd", "MaCoS-15"], false],
  ["public", ["MACOS-15"], true],
  ["public", ["arm64"], false],
  ["public", ["x64"], false],
  ["public", ["linux"], false],
  ["public", ["windows"], false],
  ["public", [], false],
  ["public", ["custom-runner"], false],
  ["public", "windows-latest", true],
  ["public", "windows-2025-vs2026", true],
  ["public", "ubuntu-slim", true],
  ["public", "ubuntu-24.04-arm", true],
  ["public", "xcode-27", true],
  ["private", ["Self-Hosted", "macOS"], true],
  ["private", ["macOS", "ARM64"], false],
  ["private", "XcOdE-27", false],
  ["public", ["self-hosted", "linux"], false],
  ["public", { "labels" => ["self-hosted", "macos"] }, false],
  ["private", "macos-15", false],
  ["private", "macos-latest", false],
  ["private", ["self-hosted", "macos"], true],
  ["private", "macos", false],
  ["public", "ubuntu-latest", true],
  ["private", "ubuntu-latest", true],
  ["public", "${{ inputs.runner }}", false]
]

check_count = 0
Dir.mktmpdir("macos-policy") do |dir|
  FileUtils.mkdir_p("#{dir}/.github/workflows")
  check = lambda do |visibility, job, expected, events = "pull_request", exceptions = {}|
    File.write("#{dir}/.github/workflows/fixture.yml", { "on" => events, "jobs" => { "test" => job } }.to_yaml)
    File.write("#{dir}/.github/macos-runner-exceptions.yml", exceptions.to_yaml)
    output, status = Open3.capture2e({ "REPOSITORY_VISIBILITY" => visibility }, "ruby", script, chdir: dir)
    abort "Unexpected result for #{visibility} #{job.inspect}: #{output}" unless status.success? == expected
    check_count += 1
  end
  cases.each { |visibility, runner, expected| check.call(visibility, { "runs-on" => runner }, expected) }
  ["public", "private"].each do |visibility|
    [false, true].each do |include_rows|
      matrix = include_rows ? { "include" => [{ "runner" => ["self-hosted", "macos"] }] } : { "runner" => [["self-hosted", "macos"]] }
      check.call(visibility, { "runs-on" => "${{ matrix.runner }}", "strategy" => { "matrix" => matrix } }, visibility == "private")
    end
  end
  job = { "runs-on" => ["self-hosted", "macos"] }
  # A legacy allowlist cannot authorize any public self-hosted job.
  exceptions = { "fixture.yml" => { "test" => "Requires a Mini-only non-extractable signing key" } }
  [
    ["release", false],
    ["workflow_dispatch", false],
    [{ "push" => { "tags" => ["v*"] } }, false],
    [{ "push" => { "branches" => ["main"] } }, false],
    [{ "push" => { "branches" => ["main"], "tags" => ["v*"] } }, false],
    ["push", false],
    [{ "push" => { "branches" => ["feature/*"] } }, false],
    ["pull_request", false],
    ["pull_request_target", false],
    [{ "release" => nil, "pull_request" => nil }, false],
    ["workflow_call", false],
    ["schedule", false]
  ].each { |events, expected| check.call("public", job, expected, events, exceptions) }
  check.call("public", job, false, "release", { "fixture.yml" => { "test" => " " } })
  check.call("public", { "runs-on" => "macos-15" }, true, "release", exceptions)
  check.call("public", job, false, "release", { "fixture.yml" => { "other" => "wrong job" } })
end
puts "#{check_count} macOS runner policy cases passed"
