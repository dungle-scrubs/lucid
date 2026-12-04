#!/usr/bin/env ruby
# Keep this guard identical across the public repositories in fleet#280.
require "yaml"

visibility = ENV.fetch("REPOSITORY_VISIBILITY")
abort "REPOSITORY_VISIBILITY must be public or private" unless %w[public private].include?(visibility)

# Image names follow https://github.com/actions/runner-images.
# Bare OS and architecture labels can select self-hosted runners.
hosted_image_pattern = /\A(?:
  macos-(?:latest|\d+)(?:-(?:intel|large|xlarge))? |
  ubuntu-(?:latest|\d+\.\d+)(?:-arm)? | ubuntu-slim |
  windows-(?:latest|\d+)(?:-vs\d+)?(?:-arm)? |
  xcode-\d+(?:-xlarge)?
)\z/x

errors = []
Dir.glob(".github/workflows/*.{yml,yaml}").sort.each do |path|
  workflow = YAML.safe_load(File.read(path), aliases: true)
  workflow.fetch("jobs", {}).each do |job_id, job|
    next unless job.key?("runs-on")

    runner = job.fetch("runs-on")
    if runner.is_a?(String) && (match = runner.match(/\A\$\{\{\s*matrix\.(\w+)\s*\}\}\z/))
      key = match[1]
      matrix = job.fetch("strategy").fetch("matrix")
      runners = matrix.fetch(key, []) + matrix.fetch("include", []).map { |row| row[key] }.compact
    else
      runners = [runner]
    end
    errors << "#{path}:#{job_id}: runner matrix has no values" if runners.empty?
    runners.each do |labels|
      labels = labels.fetch("labels") if labels.is_a?(Hash)
      labels = Array(labels).map { |label| label.to_s.downcase }
      hosted_image = labels.any? { |label| label.match?(hosted_image_pattern) }
      location = "#{path}:#{job_id}"
      if labels.any? { |label| label.to_s.include?("${{") }
        errors << "#{location}: cannot verify dynamic runner labels"
      elsif visibility == "public" && (labels.include?("self-hosted") || !hosted_image)
        errors << "#{location}: public repositories require a GitHub-hosted image and must not use self-hosted runners"
      elsif visibility == "private" && labels.any? { |label| label.match?(/\A(?:macos|xcode)-/) }
        errors << "#{location}: private macOS jobs must use [self-hosted, macos]"
      elsif visibility == "private" && labels.include?("macos") && !labels.include?("self-hosted")
        errors << "#{location}: the macos label requires self-hosted in private repositories"
      end
    end
  end
end
abort errors.join("\n") unless errors.empty?
puts "macOS runner policy passed for #{visibility} repository"
