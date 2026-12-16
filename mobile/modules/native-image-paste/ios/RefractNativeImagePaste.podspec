Pod::Spec.new do |s|
  s.name = 'RefractNativeImagePaste'
  s.version = '1.0.0'
  s.summary = 'System image paste for the Refract message composer'
  s.description = 'Adds image attachments to the existing native message input paste actions.'
  s.license = { :type => 'MIT' }
  s.author = 'Refract.Chat'
  s.homepage = 'https://refract.chat'
  s.source = { :git => 'https://github.com/Refract-Chat/Refract.Chat.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,m,swift}'
  s.public_header_files = '*.h'
  s.frameworks = 'UIKit', 'UniformTypeIdentifiers'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.test_spec 'Tests' do |test_spec|
    test_spec.source_files = 'Tests/*.m'
    test_spec.frameworks = 'XCTest'
  end
end
