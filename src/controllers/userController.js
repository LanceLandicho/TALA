const bcrypt = require('bcryptjs');
const UserModel = require('../models/userModel');
const AuditMiddleware = require('../middleware/auditMiddleware');

const ALLOWED_ROLES = [
  'RHU_ADMINISTRATOR',
  'RECORDS_STAFF',
  'HEALTHCARE_PERSONNEL',
  'ADMINISTRATIVE_STAFF'
];

const ROLE_ALIAS_MAP = {
  'RHU_ADMINISTRATOR': 'RHU_ADMINISTRATOR',
  'ADMINISTRATOR': 'RHU_ADMINISTRATOR',
  'ADMIN': 'RHU_ADMINISTRATOR',
  'RECORDS_STAFF': 'RECORDS_STAFF',
  'NURSE': 'RECORDS_STAFF',
  'HEALTHCARE_PERSONNEL': 'HEALTHCARE_PERSONNEL',
  'MIDWIFE': 'HEALTHCARE_PERSONNEL',
  'ADMINISTRATIVE_STAFF': 'ADMINISTRATIVE_STAFF',
  'DOCTOR': 'ADMINISTRATIVE_STAFF'
};

const ALLOWED_STATUSES = ['ACTIVE', 'INACTIVE'];

const UserController = {
  // Get all users (Admin only)
  async listUsers(req, res) {
    try {
      const users = await UserModel.findAll();
      // Remove passwords from response for security
      const cleanUsers = users.map(u => {
        const { password, ...userWithoutPassword } = u;
        return userWithoutPassword;
      });
      
      return res.status(200).json({
        success: true,
        users: cleanUsers
      });
    } catch (error) {
      console.error('List users error:', error);
      return res.status(500).json({
        success: false,
        message: 'An internal server error occurred while retrieving users.'
      });
    }
  },

  // Create a new user (Admin only)
  async createUser(req, res) {
    try {
      const { full_name, email, password, role } = req.body;

      // 1. Validate required fields
      if (!full_name || !full_name.trim()) {
        return res.status(400).json({ success: false, message: 'Full name is required.' });
      }
      if (!email || !email.trim()) {
        return res.status(400).json({ success: false, message: 'Email address is required.' });
      }
      if (!password || !password.trim()) {
        return res.status(400).json({ success: false, message: 'Password is required.' });
      }
      if (!role || !role.trim()) {
        return res.status(400).json({ success: false, message: 'Role assignment is required.' });
      }

      // Validate email format
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
      }

      // Validate role enum / alias
      const normalizedRole = ROLE_ALIAS_MAP[role.toUpperCase()];
      if (!normalizedRole) {
        return res.status(400).json({ success: false, message: 'Invalid role selection.' });
      }

      // Validate password length
      if (password.length < 6) {
        return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
      }

      // 2. Check if email already exists
      const existingUser = await UserModel.findByEmail(email);
      if (existingUser) {
        return res.status(400).json({ success: false, message: 'A user with this email address already exists.' });
      }

      // 3. Hash password
      const salt = bcrypt.genSaltSync(10);
      const hashedPassword = bcrypt.hashSync(password, salt);

      // 4. Save new user to users table
      const newUser = await UserModel.create({
        full_name: full_name.trim(),
        email: email.toLowerCase().trim(),
        password: hashedPassword,
        role: normalizedRole,
        status: 'ACTIVE' // Default status
      });

      const { password: _, ...userWithoutPassword } = newUser;

      await AuditMiddleware.logActivity(req.user.id, req.user.email, 'USER_CREATED', `Created user ${newUser.email} with role ${newUser.role}`, req);

      return res.status(201).json({
        success: true,
        message: `Account created successfully for ${full_name}.`,
        user: userWithoutPassword
      });

    } catch (error) {
      console.error('Create user error:', error);
      return res.status(500).json({
        success: false,
        message: 'An internal server error occurred while creating the user.'
      });
    }
  },

  // Update user role, status, email, password, or full_name (Admin only)
  async updateUser(req, res) {
    try {
      const { id } = req.params;
      const { role, status, email, password, full_name } = req.body;

      // Find user to verify existence
      const user = await UserModel.findById(id);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found.' });
      }

      // Prevent admin from deactivating or demoting their own administrator account
      if (user.id === req.user.id) {
        if (status && status !== 'ACTIVE') {
          return res.status(400).json({ 
            success: false, 
            message: 'Safety Guard: You cannot deactivate your own administrator account.' 
          });
        }
        if (role && role !== 'RHU_ADMINISTRATOR') {
          return res.status(400).json({ 
            success: false, 
            message: 'Safety Guard: You cannot change your own administrator role.' 
          });
        }
      }

      const updates = {};
      const changesList = [];

      // 1. Full name validation & update
      if (full_name !== undefined) {
        const trimmedName = full_name.trim();
        if (!trimmedName) {
          return res.status(400).json({ success: false, message: 'Full name cannot be empty.' });
        }
        if (trimmedName !== user.full_name) {
          updates.full_name = trimmedName;
          changesList.push('name');
        }
      }

      // 2. Email validation & update
      if (email !== undefined) {
        const trimmedEmail = email.toLowerCase().trim();
        if (!trimmedEmail) {
          return res.status(400).json({ success: false, message: 'Email address cannot be empty.' });
        }
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(trimmedEmail)) {
          return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
        }
        if (trimmedEmail !== user.email.toLowerCase()) {
          // Check uniqueness across users
          const existingUser = await UserModel.findByEmail(trimmedEmail);
          if (existingUser && existingUser.id !== id) {
            return res.status(400).json({ success: false, message: 'A user with this email address already exists.' });
          }
          updates.email = trimmedEmail;
          changesList.push(`email to ${trimmedEmail}`);
        }
      }

      // 3. Password validation & update
      if (password !== undefined && password !== null && String(password).trim() !== '') {
        const passwordStr = String(password);
        if (passwordStr.length < 6) {
          return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
        }
        const salt = bcrypt.genSaltSync(10);
        updates.password = bcrypt.hashSync(passwordStr, salt);
        changesList.push('password');
      }

      // 4. Role validation & update
      if (role !== undefined) {
        const normalizedRole = ROLE_ALIAS_MAP[String(role).toUpperCase()];
        if (!normalizedRole) {
          return res.status(400).json({ success: false, message: 'Invalid role selection.' });
        }
        if (normalizedRole !== user.role) {
          updates.role = normalizedRole;
          changesList.push(`role to ${normalizedRole}`);
        }
      }

      // 5. Status validation & update
      if (status !== undefined) {
        if (!ALLOWED_STATUSES.includes(status)) {
          return res.status(400).json({ success: false, message: 'Invalid status selection.' });
        }
        if (status !== user.status) {
          updates.status = status;
          changesList.push(`status to ${status}`);
        }
      }

      if (Object.keys(updates).length === 0) {
        const { password: _, ...currentWithoutPassword } = user;
        return res.status(200).json({ 
          success: true, 
          message: 'No changes were made to the user account.',
          user: currentWithoutPassword
        });
      }

      const updatedUser = await UserModel.update(id, updates);
      const { password: _, ...userWithoutPassword } = updatedUser;

      // Keep current admin session up to date if updating own profile details
      if (user.id === req.user.id && req.session && req.session.user) {
        req.session.user = {
          ...req.session.user,
          ...userWithoutPassword
        };
      }

      await AuditMiddleware.logActivity(
        req.user.id, 
        req.user.email, 
        'USER_UPDATED', 
        `Updated user account ${user.email} (${changesList.join(', ')})`, 
        req
      );

      return res.status(200).json({
        success: true,
        message: `Account for ${userWithoutPassword.full_name} (${userWithoutPassword.email}) updated successfully.`,
        user: userWithoutPassword
      });

    } catch (error) {
      console.error('Update user error:', error);
      return res.status(500).json({
        success: false,
        message: 'An internal server error occurred while updating the user.'
      });
    }
  },

  // Delete user account (Admin only)
  async deleteUser(req, res) {
    try {
      const { id } = req.params;

      if (!id || id === 'undefined' || id === 'null') {
        return res.status(400).json({ success: false, message: 'Invalid user ID.' });
      }

      // 1. Verify user exists
      const user = await UserModel.findById(id);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found.' });
      }

      // 2. Prevent admin from deleting their own account
      if (user.id === req.user.id) {
        return res.status(400).json({
          success: false,
          message: 'Safety Guard: You cannot delete your own administrator account.'
        });
      }

      // 3. Delete from database
      await UserModel.delete(id);

      // 4. Audit log
      await AuditMiddleware.logActivity(
        req.user.id,
        req.user.email,
        'USER_DELETED',
        `Deleted user account ${user.email} (${user.full_name}, role: ${user.role})`,
        req
      );

      return res.status(200).json({
        success: true,
        message: `Account for ${user.full_name} (${user.email}) has been permanently deleted.`
      });

    } catch (error) {
      console.error('Delete user error:', error);
      return res.status(500).json({
        success: false,
        message: 'An internal server error occurred while deleting the user.'
      });
    }
  }
};

module.exports = UserController;
