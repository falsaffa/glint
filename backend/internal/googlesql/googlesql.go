// Package googlesql reads BigQuery's SQL with Google's own parser. It only
// reads SQL, and never connects to anything.
package googlesql

import (
	"errors"
	"fmt"

	g "github.com/goccy/go-googlesql"
)

// Warm loads the parser, which takes a moment the first time.
func Warm() { _, _ = Parse("SELECT 1") }

// Parse reads a single statement. Its errors are written for the user.
func Parse(sql string) (statement g.ASTStatementNode, err error) {
	// The parser is C++ translated to Go. Should it ever fail on some SQL, that
	// SQL can't be read, which callers handle, and Glint goes on.
	defer func() {
		if p := recover(); p != nil {
			statement, err = nil, errors.New("the SQL couldn't be read")
		}
	}()
	if err := g.Init(); err != nil {
		return nil, fmt.Errorf("load the parser: %w", err)
	}
	options, err := options()
	if err != nil {
		return nil, fmt.Errorf("set up the parser: %w", err)
	}
	out, err := g.ParseStatement(sql, options)
	if err != nil {
		return nil, err
	}
	return out.Statement()
}

// options turns on the SQL that BigQuery has. The parser empties the language
// options it's given on their first use, so each parse needs new ones.
func options() (*g.ParserOptions, error) {
	language, err := g.NewLanguageOptions()
	if err != nil {
		return nil, err
	}
	if err := language.EnableMaximumLanguageFeatures(); err != nil {
		return nil, err
	}
	for _, feature := range []g.LanguageFeature{
		g.LanguageFeatureFeatureQualify, g.LanguageFeatureFeatureAllowDashesInTableName, g.LanguageFeatureFeaturePipes,
	} {
		if err := language.EnableLanguageFeature(feature); err != nil {
			return nil, err
		}
	}
	if err := language.EnableReservableKeyword("QUALIFY", true); err != nil {
		return nil, err
	}
	options, err := g.NewParserOptions()
	if err != nil {
		return nil, err
	}
	return options, options.SetLanguageOptions(language)
}

// IsQuery reports whether a statement is a SELECT, and not a write or a script.
func IsQuery(statement g.ASTStatementNode) bool {
	_, ok := statement.(*g.ASTQueryStatement)
	return ok
}
