package auditlog

import (
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/reflect/protoregistry"

	_ "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// A new API method fails this test until it's in methods, with what it records
// or why it records nothing.
func TestEveryMethodIsAccountedFor(t *testing.T) {
	left := map[string]bool{}
	for name := range methods {
		left[name] = true
	}
	protoregistry.GlobalFiles.RangeFilesByPackage("glint.v1", func(file protoreflect.FileDescriptor) bool {
		for i := range file.Services().Len() {
			service := file.Services().Get(i)
			for j := range service.Methods().Len() {
				name := string(service.Name()) + "." + string(service.Methods().Get(j).Name())
				delete(left, name)
				m, ok := methods[name]
				if !ok {
					t.Errorf("%s: does it change something? Then record it with audit.Record, in the same transaction. Does it open content? Then note it with an audit.Writer. Either way, add it to methods in methods.go. If not, add it there with why. See docs/specs/20261225123243-audit-log.md.", name)
				} else if (len(m.adds) == 0) == (m.not == "") {
					t.Errorf("%s needs either what it records, or why it records nothing", name)
				}
			}
		}
		return true
	})
	for name := range left {
		t.Errorf("%s isn't a method any more, so take it out of methods.go", name)
	}
}
