package main

import (
	"net"
	"sync"
)

// capped closes a connection from an address that already holds `each`, so that one worker can't take them all.
type capped struct {
	net.Listener
	each int
	mu   sync.Mutex
	held map[string]int
}

func (c *capped) Accept() (net.Conn, error) {
	for {
		conn, err := c.Listener.Accept()
		if err != nil {
			return nil, err
		}
		address, _, _ := net.SplitHostPort(conn.RemoteAddr().String())
		if c.take(address) {
			return &counted{Conn: conn, release: sync.OnceFunc(func() { c.give(address) })}, nil
		}
		conn.Close()
	}
}

func (c *capped) take(address string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.held[address] >= c.each {
		return false
	}
	c.held[address]++
	return true
}

func (c *capped) give(address string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.held[address]--; c.held[address] <= 0 {
		delete(c.held, address)
	}
}

type counted struct {
	net.Conn
	release func()
}

func (c *counted) Close() error {
	c.release()
	return c.Conn.Close()
}
