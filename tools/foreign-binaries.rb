# frozen_string_literal: true

# Fails when the image holds an x64 ELF file that is not on the list of ones no updater runs.
# Upstream downloads some tools by a fixed x64 name, which `bundle check` does not notice.
require "find"

EM_X86_64 = 0x3E
SKIPPED = %w[/proc /sys /dev /foreign-binaries.rb /foreign-binaries.txt].freeze

allowed = File.readlines(ARGV.fetch(0), chomp: true).reject { |line| line.empty? || line.start_with?("#") }
found = []
scanned = 0
Find.find("/") do |path|
  Find.prune if SKIPPED.include?(path)
  stat = File.lstat(path)
  next unless stat.file? && stat.size > 20

  header = File.binread(path, 20)
  next unless header.start_with?("\x7FELF".b)

  scanned += 1
  found << path if header[18, 2].unpack1("v") == EM_X86_64
end
abort "No ELF files found, so the scan did not work" if scanned.zero?

unexpected = found.reject { |path| allowed.any? { |pattern| File.fnmatch?(pattern, path, File::FNM_PATHNAME) } }
puts "#{scanned} ELF files, #{found.size} for x64, #{unexpected.size} of those unexpected"
abort unexpected.first(200).join("\n") unless unexpected.empty?
