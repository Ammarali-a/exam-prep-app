// server.js
const express = require('express');
const mysql = require('mysql2');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const fs = require('fs');

// Inside Docker, the MySQL server on the host is reachable as host.docker.internal
const isInDocker = fs.existsSync('/.dockerenv');

const app = express();
const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || 'your_jwt_secret_key_change_in_production';

// Middleware
app.use(cors());
app.use(bodyParser.json());
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// Database connection
// Use DB_SSL=true for hosted MySQL providers that require TLS (for example TiDB Cloud).
const dbConfig = {
    host: process.env.DB_HOST || (isInDocker ? 'host.docker.internal' : 'localhost'),
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'exams_apps',
    enableKeepAlive: true
};

if (process.env.DB_SSL === 'true') {
    dbConfig.ssl = { minVersion: 'TLSv1.2', rejectUnauthorized: true };
}

const db = mysql.createConnection(dbConfig);

db.connect((err) => {
    if (err) {
        console.error('Database connection failed: ' + err.stack);
        return;
    }
    console.log('Connected to ' + dbConfig.database + ' database.');
});

// Keep the server alive if the database drops the connection.
db.on('error', (err) => {
    console.error('Database connection error: ' + err.message);
});

// Authentication middleware
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    
    if (!token) {
        return res.status(401).json({ error: 'Access token required' });
    }
    
    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(403).json({ error: 'Invalid token' });
        }
        req.user = user;
        next();
    });
};

// Routes

// User registration
app.post('/api/register', async (req, res) => {
    const { username, email, password, role } = req.body;
    
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const query = 'INSERT INTO users10 (username, email, password, role) VALUES (?, ?, ?, ?)';
        
        db.execute(query, [username, email, hashedPassword, role || 'student'], (err, results) => {
            if (err) {
                if (err.code === 'ER_DUP_ENTRY') {
                    return res.status(400).json({ error: 'Username or email already exists' });
                }
                return res.status(500).json({ error: 'Database error' });
            }
            res.status(201).json({ message: 'User created successfully', userId: results.insertId });
        });
    } catch (error) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

// User login
app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    
    const query = 'SELECT * FROM users10 WHERE username = ?';
    db.execute(query, [username], async (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        
        if (results.length === 0) {
            return res.status(400).json({ error: 'Invalid credentials' });
        }
        
        const user = results[0];
        const validPassword = await bcrypt.compare(password, user.password);
        
        if (!validPassword) {
            return res.status(400).json({ error: 'Invalid credentials' });
        }
        
        const token = jwt.sign(
            { id: user.id, username: user.username, role: user.role },
            JWT_SECRET,
            { expiresIn: '24h' }
        );
        
        res.json({ 
            token, 
            user: { id: user.id, username: user.username, role: user.role } 
        });
    });
});

// Get all quizzes
app.get('/api/quizzes', authenticateToken, (req, res) => {
    const query = 'SELECT * FROM quizzes10';
    db.execute(query, (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json(results);
    });
});

// Get specific quiz
app.get('/api/quizzes/:id', authenticateToken, (req, res) => {
    const quizId = req.params.id;
    const query = 'SELECT * FROM quizzes10 WHERE id = ?';
    
    db.execute(query, [quizId], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        
        if (results.length === 0) {
            return res.status(404).json({ error: 'Quiz not found' });
        }
        
        res.json(results[0]);
    });
});

// Get quiz questions
app.get('/api/quizzes/:id/questions', authenticateToken, (req, res) => {
    const quizId = req.params.id;
    const query = 'SELECT id, question_text, option_a, option_b, option_c, option_d, points FROM questions1 WHERE quiz_id = ? ORDER BY id';
    
    db.execute(query, [quizId], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json(results);
    });
});

// Submit quiz results
app.post('/api/results', authenticateToken, (req, res) => {
    const { quiz_id, answers, time_taken } = req.body;
    const user_id = req.user.id;

    if (!quiz_id || !Array.isArray(answers)) {
        return res.status(400).json({ error: 'Quiz id and answers are required' });
    }

    const quizQuery = 'SELECT id, question_text, option_a, option_b, option_c, option_d, correct_answer, points FROM questions1 WHERE quiz_id = ? ORDER BY id';

    db.execute(quizQuery, [quiz_id], (err, questions) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        if (questions.length === 0) {
            return res.status(400).json({ error: 'Quiz has no questions' });
        }

        // Score on the server so the browser never needs the correct answers.
        // The total is the max points, so the saved score and total always match.
        let score = 0;
        let total_points = 0;
        questions.forEach((question, index) => {
            const points = Number(question.points) || 1;
            total_points += points;
            const answer = typeof answers[index] === 'string' ? answers[index].toLowerCase() : null;
            if (answer === question.correct_answer) {
                score += points;
            }
        });

        const timeTaken = Number(time_taken) || 0;
        const query = 'INSERT INTO results1 (user_id, quiz_id, score, total_questions, time_taken) VALUES (?, ?, ?, ?, ?)';

        db.execute(query, [user_id, quiz_id, score, total_points, timeTaken], (err, results) => {
            if (err) {
                return res.status(500).json({ error: 'Database error' });
            }
            res.json({
                message: 'Results saved successfully',
                result_id: results.insertId,
                score: score,
                total_questions: total_points
            });
        });
    });
});

// Get user results
app.get('/api/results', authenticateToken, (req, res) => {
    const user_id = req.user.id;
    const query = `
        SELECT r.*, q.title 
        FROM results1 r 
        JOIN quizzes10 q ON r.quiz_id = q.id 
        WHERE r.user_id = ? 
        ORDER BY r.completed_at DESC
    `;
    
    db.execute(query, [user_id], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json(results);
    });
});

// Get specific result
app.get('/api/results/:id', authenticateToken, (req, res) => {
    const result_id = req.params.id;
    const user_id = req.user.id;
    
    const query = `
        SELECT r.*, q.title 
        FROM results1 r 
        JOIN quizzes10 q ON r.quiz_id = q.id 
        WHERE r.id = ? AND r.user_id = ?
    `;
    
    db.execute(query, [result_id, user_id], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        
        if (results.length === 0) {
            return res.status(404).json({ error: 'Result not found' });
        }
        
        res.json(results[0]);
    });
});

// Admin routes - Add quiz
app.post('/api/admin/quizzes', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
    }
    
    const { title, description, category, time_limit } = req.body;
    const created_by = req.user.id;
    
    const query = 'INSERT INTO quizzes10 (title, description, category, time_limit, created_by) VALUES (?, ?, ?, ?, ?)';
    
    db.execute(query, [title, description, category, time_limit, created_by], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json({ message: 'Quiz created successfully', quiz_id: results.insertId });
    });
});

// Admin routes - Add question
app.post('/api/admin/questions', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
    }
    
    const { quiz_id, question_text, option_a, option_b, option_c, option_d, correct_answer, points } = req.body;
    
    const query = 'INSERT INTO questions1 (quiz_id, question_text, option_a, option_b, option_c, option_d, correct_answer, points) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
    
    db.execute(query, [quiz_id, question_text, option_a, option_b, option_c, option_d, correct_answer, points || 1], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json({ message: 'Question added successfully', question_id: results.insertId });
    });
});

// Admin routes - Get all questions for a quiz
app.get('/api/admin/quizzes/:id/questions', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
    }
    
    const quizId = req.params.id;
    const query = 'SELECT * FROM questions1 WHERE quiz_id = ?';
    
    db.execute(query, [quizId], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json(results);
    });
});

// Admin routes - Update question
app.put('/api/admin/questions/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
    }
    
    const questionId = req.params.id;
    const { question_text, option_a, option_b, option_c, option_d, correct_answer, points } = req.body;
    
    const query = 'UPDATE questions1 SET question_text = ?, option_a = ?, option_b = ?, option_c = ?, option_d = ?, correct_answer = ?, points = ? WHERE id = ?';
    
    db.execute(query, [question_text, option_a, option_b, option_c, option_d, correct_answer, points || 1, questionId], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json({ message: 'Question updated successfully' });
    });
});

// Admin routes - Delete question
app.delete('/api/admin/questions/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
    }
    
    const questionId = req.params.id;
    const query = 'DELETE FROM questions1 WHERE id = ?';
    
    db.execute(query, [questionId], (err, results) => {
        if (err) {
            return res.status(500).json({ error: 'Database error' });
        }
        res.json({ message: 'Question deleted successfully' });
    });
});

// Error handling middleware
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ error: 'Something went wrong!' });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
});