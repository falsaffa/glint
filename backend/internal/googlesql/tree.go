package googlesql

import (
	"errors"
	"strings"

	g "github.com/goccy/go-googlesql"
)

// Node is a part of a statement. Its Kind is Google's own name for it, such as
// Select or BinaryExpression.
type Node struct {
	Kind string
	// Start and End are where it is in the SQL, in bytes. An expression's leave
	// out parentheses around it.
	Start, End int
	Children   []*Node
	// Text is an identifier's name or a string's value, without quotes, and a
	// number, TRUE, or FALSE as written.
	Text string
	// Type is what a type is called, or a typed constant's, such as DATE in
	// DATE '2026-01-31'.
	Type string
	// Op is an operator, such as "=" or "IS". Not is whether NOT is part of it.
	Op  string
	Not bool
}

// maxDepth is far deeper than SQL that people write.
const maxDepth = 500

// Tree reads a single statement into nodes. Its errors are written for the user.
func Tree(sql string) (root *Node, err error) {
	defer func() {
		if p := recover(); p != nil {
			root, err = nil, errors.New("the SQL couldn't be read")
		}
	}()
	statement, err := Parse(sql)
	if err != nil {
		return nil, err
	}
	return convert(sql, statement, 0)
}

func convert(sql string, from g.ASTNode, depth int) (*Node, error) {
	if depth > maxDepth {
		return nil, errors.New("the SQL is nested too deeply")
	}
	var (
		n   = &Node{}
		err error
	)
	if n.Kind, err = from.GetNodeKindString(); err != nil {
		return nil, err
	}
	at, err := from.Location()
	if err != nil {
		return nil, err
	}
	start, err := at.Start()
	if err != nil {
		return nil, err
	}
	end, err := at.End()
	if err != nil {
		return nil, err
	}
	from32, err := start.GetByteOffset()
	if err != nil {
		return nil, err
	}
	to32, err := end.GetByteOffset()
	if err != nil {
		return nil, err
	}
	n.Start, n.End = int(from32), int(to32)
	if n.Start < 0 || n.End < n.Start || n.End > len(sql) {
		return nil, errors.New("the SQL couldn't be read")
	}

	switch v := from.(type) {
	case *g.ASTIdentifier:
		n.Text, err = v.GetAsString()
	case *g.ASTStringLiteral:
		n.Text, err = v.StringValue()
	case *g.ASTIntLiteral, *g.ASTFloatLiteral, *g.ASTBooleanLiteral:
		n.Text = sql[n.Start:n.End]
	case g.ASTTypeNode:
		n.Type = sql[n.Start:n.End]
	case *g.ASTUnaryExpression:
		n.Op, err = v.GetSQLForOperator()
	case *g.ASTBinaryExpression:
		if n.Op, err = v.GetSQLForOperator(); err == nil {
			n.Op = strings.TrimSuffix(n.Op, " NOT")
			n.Not, err = v.IsNot()
		}
	case *g.ASTBetweenExpression:
		n.Not, err = v.IsNot()
	case *g.ASTInExpression:
		n.Not, err = v.IsNot()
	}
	if err != nil {
		return nil, err
	}
	count, err := from.NumChildren()
	if err != nil {
		return nil, err
	}
	for i := range count {
		child, err := from.Child(i)
		if err != nil {
			return nil, err
		}
		c, err := convert(sql, child, depth+1)
		if err != nil {
			return nil, err
		}
		// Google notes where some operators are as if they were parts.
		if c.Kind != "Location" {
			n.Children = append(n.Children, c)
		}
	}
	if n.Kind == "DateOrTimeLiteral" && len(n.Children) > 0 {
		n.Type = strings.TrimSpace(sql[n.Start:n.Children[0].Start])
	}
	return n, nil
}

// Child is n's first child of a kind, or nil.
func (n *Node) Child(kind string) *Node {
	for _, c := range n.Children {
		if c.Kind == kind {
			return c
		}
	}
	return nil
}

// Walk calls visit for n and everything under it, in order. When visit returns
// false, Walk skips what is under that node.
func (n *Node) Walk(visit func(*Node) bool) {
	if !visit(n) {
		return
	}
	for _, c := range n.Children {
		c.Walk(visit)
	}
}
