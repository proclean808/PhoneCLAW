package platformula

import (
	"bufio"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
)

// NodeInfo describes the node Modelplexer runs on
type NodeInfo struct {
	ID         string     `json:"id"`
	Role       string     `json:"role,omitempty"`
	Hostname   string     `json:"hostname"`
	OS         string     `json:"os"`
	Arch       string     `json:"arch"`
	Termux     bool       `json:"termux"`
	CPUs       int        `json:"cpus"`
	MemTotalMB int        `json:"memTotalMB,omitempty"`
	Locality   string     `json:"locality"`
	Device     DeviceInfo `json:"device"`
}

// DeviceInfo holds declared and detected device capabilities
type DeviceInfo struct {
	Model    string   `json:"model,omitempty"`
	Declared []string `json:"declared"`
	Detected []string `json:"detected"`
}

// DetectNode combines the configured node section with what can be detected locally
func DetectNode(cfg NodeConfig) NodeInfo {
	hostname, _ := os.Hostname()

	n := NodeInfo{
		ID:       cfg.ID,
		Role:     cfg.Role,
		Hostname: hostname,
		OS:       runtime.GOOS,
		Arch:     runtime.GOARCH,
		Termux:   isTermux(),
		CPUs:     runtime.NumCPU(),
		Locality: cfg.Locality,
		Device: DeviceInfo{
			Declared: append([]string{}, cfg.Device.Capabilities...),
			Detected: []string{},
		},
	}

	if n.ID == "" {
		n.ID = hostname
	}

	if n.Locality == "" {
		n.Locality = "local"
	}

	n.MemTotalMB = memTotalMB()

	if n.Termux {
		n.Device.Detected = append(n.Device.Detected, "termux")
	}

	// termux-api exposes device hardware (sensors, telephony, camera, ...) to the shell
	if _, err := exec.LookPath("termux-battery-status"); err == nil {
		n.Device.Detected = append(n.Device.Detected, "termux-api")
	}

	if _, err := exec.LookPath("getprop"); err == nil {
		n.Device.Detected = append(n.Device.Detected, "android")
		if out, err := exec.Command("getprop", "ro.product.model").Output(); err == nil {
			n.Device.Model = strings.TrimSpace(string(out))
		}
	}

	return n
}

func isTermux() bool {
	return os.Getenv("TERMUX_VERSION") != "" || strings.Contains(os.Getenv("PREFIX"), "com.termux")
}

func memTotalMB() int {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0
	}

	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) >= 2 && fields[0] == "MemTotal:" {
			kb, err := strconv.Atoi(fields[1])
			if err != nil {
				return 0
			}

			return kb / 1024
		}
	}

	return 0
}
